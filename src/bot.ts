import {Client, Collection, User} from 'discord.js';
import {inject, injectable} from 'inversify';
import ora from 'ora';
import {TYPES} from './types.js';
import container from './inversify.config.js';
import Command from './commands/index.js';
import debug from './utils/debug.js';
import handleGuildCreate from './events/guild-create.js';
import handleVoiceStateUpdate from './events/voice-state-update.js';
import {isUserInVoice} from './utils/channels.js';
import {isBlacklisted, resolveOwnerId} from './utils/access.js';
import {isAdminGuild} from './utils/admin-guilds.js';
import {checkAllGuilds, getGuildState, leaveIfNotAllowed, ownLeaves} from './utils/licenses.js';
import {notifyOwner} from './utils/access.js';
import Config from './services/config.js';
import {generateDependencyReport} from '@discordjs/voice';
import {REST} from '@discordjs/rest';
import {Routes} from 'discord-api-types/v10';
import registerCommandsOnGuild from './utils/register-commands-on-guild.js';
import {BOT_INVITE_PERMISSIONS} from './utils/constants.js';
import type SessionPlayer from './services/session-player.js';
import {SESSION_BUTTON_PREFIX} from './utils/build-session-message.js';
import {errorEmbed, notice} from './utils/embeds.js';
import {CONTROL_COMMANDS, SKIP_COMMANDS, decideControl} from './utils/dj.js';
import QueuePersistence from './services/queue-persistence.js';
import RestartCoordinator from './services/restart-coordinator.js';
import {isRestarting, RESTART_NOTICE} from './utils/restart-state.js';
import {prepareCustomEmojis} from './utils/custom-emojis.js';
import {setAutoplayClient} from './services/autoplay.js';
import {startRadioSupervisor} from './services/radio-supervisor.js';
import {radioModeDenial} from './utils/radio-mode.js';
import {startPanel} from './panel/server.js';
import PlayerManager from './managers/player.js';
import {GuildMember} from 'discord.js';

const sanitizeErrorDetail = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/(["']?\b(?:api[-_]?key|key|token|authorization|cookie)["']?\s*[:=]\s*)(?:["'][^"']*["']|Bearer\s+[^,;\s]+|[^,;\s}\]]+)/gi, '$1[redacted]')
    .replace(/\b(authorization|cookie)\s*[:=]\s*[^\r\n]*/gi, '$1: [redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
};

const sanitizeErrorForLog = (error: unknown) => {
  const name = error instanceof Error ? error.name : 'Error';
  const detail = sanitizeErrorDetail(error);

  return `${name}: ${detail || 'unknown error'}`;
};

@injectable()
export default class {
  private readonly client: Client;
  private readonly config: Config;
  private readonly shouldRegisterCommandsOnBot: boolean;
  private readonly commandsByName!: Collection<string, Command>;
  private readonly commandsByButtonId!: Collection<string, Command>;

  constructor(@inject(TYPES.Client) client: Client, @inject(TYPES.Config) config: Config) {
    this.client = client;
    this.config = config;
    this.shouldRegisterCommandsOnBot = config.REGISTER_COMMANDS_ON_BOT;
    this.commandsByName = new Collection();
    this.commandsByButtonId = new Collection();
  }

  public async register(): Promise<void> {
    // Close persisted sessions before login, before Discord can deliver /play.
    await container.get<SessionPlayer>(TYPES.Services.SessionPlayer).prepareRecovery();
    // Load in commands
    for (const command of container.getAll<Command>(TYPES.Command)) {
      // Make sure we can serialize to JSON without errors
      try {
        command.slashCommand.toJSON();
      } catch (error) {
        console.error(error);
        throw new Error(`Could not serialize /${command.slashCommand.name ?? ''} to JSON`);
      }

      if (command.slashCommand.name) {
        this.commandsByName.set(command.slashCommand.name, command);
      }

      if (command.handledButtonIds) {
        for (const buttonId of command.handledButtonIds) {
          this.commandsByButtonId.set(buttonId, command);
        }
      }
    }

    this.commandsByName.get('help')?.setCommands?.([...this.commandsByName.values()]);

    // Register event handlers
    // eslint-disable-next-line complexity
    this.client.on('interactionCreate', async interaction => {
      try {
        // Nur auf Servern des Bot-Besitzers oder mit Lizenz. In der Frist nach
        // dem Beitritt ist nur /license nutzbar, danach verlässt der Bot den Server.
        if (interaction.guild) {
          const state = await getGuildState(interaction.guild);
          const isLicenseCommand = interaction.isChatInputCommand() && interaction.commandName === 'license';
          if (state.kind === 'denied' || state.kind === 'blocked' || (state.kind === 'grace' && !isLicenseCommand)) {
            const message = state.kind === 'grace'
              ? `dieser Server ist nicht lizenziert. Wer eine Lizenz hat, kann ihn mit \`/license activate\` (oder \`/license redeem\`) freischalten, sonst verlasse ich ihn <t:${Math.floor(state.until.getTime() / 1000)}:R>.`
              : state.kind === 'blocked'
                ? 'dieser Server ist für den Bot gesperrt, deshalb verlasse ich ihn.'
                : 'dieser Server ist nicht lizenziert, deshalb verlasse ich ihn.';
            if (interaction.isAutocomplete()) {
              await interaction.respond([]).catch(() => undefined);
            } else if (interaction.isRepliable()) {
              await interaction.reply({embeds: [errorEmbed(message)], ephemeral: true}).catch(() => undefined);
            }

            if (state.kind === 'denied' || state.kind === 'blocked') {
              await leaveIfNotAllowed(interaction.guild);
            }

            return;
          }
        }

        if (await isBlacklisted(interaction.user.id)) {
          if (interaction.isAutocomplete()) {
            await interaction.respond([]);
          } else if (interaction.isRepliable()) {
            await interaction.reply({embeds: [errorEmbed('du bist für diesen Bot gesperrt')], ephemeral: true});
          }

          return;
        }

        if (interaction.isCommand()) {
          const command = this.commandsByName.get(interaction.commandName);

          if (!command || !interaction.isChatInputCommand()) {
            return;
          }

          if (!interaction.guild) {
            await interaction.reply({embeds: [errorEmbed('den Bot kannst du nicht in Direktnachrichten benutzen')]});
            return;
          }

          // Nur-Radio-Modus: abspielen und steuern darf nur der Bot-Besitzer.
          if (interaction.commandName === 'play' || CONTROL_COMMANDS.has(interaction.commandName)
            || (interaction.commandName === 'favorites' && interaction.options.getSubcommand() === 'use')) {
            // Vor einem Neustart laufen die Songs nur noch zu Ende. Ausmachen geht weiterhin.
            if (isRestarting() && !['stop', 'disconnect'].includes(interaction.commandName)) {
              await interaction.reply({embeds: [notice('info', '🔄 Neustart steht an', RESTART_NOTICE)], ephemeral: true});
              return;
            }

            const denial = await radioModeDenial(interaction.user.id, interaction.guild.id);
            if (denial) {
              await interaction.reply({embeds: [notice('info', '📻 Nur Radio', denial.charAt(0).toUpperCase() + denial.slice(1))], ephemeral: true});
              return;
            }
          }

          const requiresVC = command.requiresVC instanceof Function ? command.requiresVC(interaction) : command.requiresVC;
          if (requiresVC && interaction.member && !isUserInVoice(interaction.guild, interaction.member.user as User)) {
            await interaction.reply({embeds: [errorEmbed('du musst in einem Sprachkanal sein')], ephemeral: true});
            return;
          }

          // DJ-Rolle / Abstimmung zum Überspringen (per /config einstellbar).
          if (CONTROL_COMMANDS.has(interaction.commandName) && interaction.member instanceof GuildMember) {
            const player = container.get<PlayerManager>(TYPES.Managers.Player).getExisting(interaction.guild.id);
            if (player) {
              const decision = await decideControl(interaction.guild, interaction.member, player, SKIP_COMMANDS.has(interaction.commandName) ? 'skip' : 'control');
              if (!decision.ok) {
                await interaction.reply(decision.vote
                  ? {embeds: [notice('info', decision.message)]}
                  : {embeds: [errorEmbed(decision.message)], ephemeral: true, allowedMentions: {parse: []}});
                return;
              }
            }
          }

          if (command.execute) {
            await command.execute(interaction);
          }
        } else if (interaction.isButton()) {
          if (interaction.customId.startsWith(SESSION_BUTTON_PREFIX)) {
            if (isRestarting()) {
              await interaction.reply({embeds: [notice('info', '🔄 Neustart steht an', RESTART_NOTICE)], ephemeral: true});
              return;
            }

            await container.get<SessionPlayer>(TYPES.Services.SessionPlayer).handleButton(interaction);
            return;
          }

          const command = this.commandsByButtonId.get(interaction.customId);

          if (!command) {
            return;
          }

          if (command.handleButtonInteraction) {
            await command.handleButtonInteraction(interaction);
          }
        } else if (interaction.isAutocomplete()) {
          const command = this.commandsByName.get(interaction.commandName);

          if (!command) {
            return;
          }

          if (command.handleAutocompleteInteraction) {
            await command.handleAutocompleteInteraction(interaction);
          }
        }
      } catch (error: unknown) {
        const sanitizedError = sanitizeErrorForLog(error);
        debug(sanitizedError);
        const interactionName = interaction.isCommand() || interaction.isAutocomplete()
          ? `/${interaction.commandName}`
          : interaction.isButton()
            ? `button:${interaction.customId}`
            : interaction.type.toString();
        console.error(`Discord interaction failed (${interactionName}, guild=${interaction.guildId ?? 'dm'}, channel=${interaction.channelId ?? 'unknown'}, user=${interaction.user.id}): ${sanitizedError}`);
        const userSafeError = new Error(sanitizeErrorDetail(error));

        // This can fail if the message was deleted, and we don't want to crash the whole bot
        try {
          if ((interaction.isCommand() || interaction.isButton()) && (interaction.replied || interaction.deferred)) {
            await interaction.editReply({content: '', embeds: [errorEmbed(userSafeError)]});
          } else if (interaction.isCommand() || interaction.isButton()) {
            await interaction.reply({embeds: [errorEmbed(userSafeError)], ephemeral: true});
          }
        } catch {}
      }
    });

    const spinner = ora('📡 connecting to Discord...').start();

    const presence = {
      activities: [{
        name: this.config.BOT_ACTIVITY,
        type: this.config.BOT_ACTIVITY_TYPE,
        url: this.config.BOT_ACTIVITY_URL === '' ? undefined : this.config.BOT_ACTIVITY_URL,
      }],
      status: this.config.BOT_STATUS,
    };

    this.client.once('ready', async () => {
      debug(generateDependencyReport());
      // Vor den Player-Karten, damit sie gleich die eigenen Emojis zeigen.
      await prepareCustomEmojis(this.client);

      try {
        await container.get<SessionPlayer>(TYPES.Services.SessionPlayer).recover(this.client);
      } catch (error: unknown) {
        console.error(`Listening-session recovery failed: ${sanitizeErrorForLog(error)}`);
        this.client.destroy();
        return;
      }

      // Server ohne Bot-Besitzer und ohne Lizenz verlassen, beim Start und danach alle 5 Minuten.
      try {
        const ownerId = await resolveOwnerId(this.client);
        console.log(`Bot-Besitzer: ${ownerId}`);
        await checkAllGuilds(this.client);
        setInterval(() => {
          void checkAllGuilds(this.client);
        }, 5 * 60 * 1000);
      } catch (error: unknown) {
        console.error(`Besitzer-Check fehlgeschlagen: ${sanitizeErrorForLog(error)}`);
      }

      // Update commands
      const rest =new REST({version: '10'}).setToken(this.config.DISCORD_TOKEN);
      if (this.shouldRegisterCommandsOnBot) {
        spinner.text = '📡 updating commands on bot...';
        await rest.put(
          Routes.applicationCommands(this.client.user!.id),
          // Admin-Befehle werden nie global registriert.
          {body: this.commandsByName.filter(command => !command.ownerOnly).map(command => command.slashCommand.toJSON())},
        );
      } else {
        spinner.text = '📡 updating commands in all guilds...';

        await Promise.all([
          ...this.client.guilds.cache.map(async guild => {
            // Admin-Befehle nur auf ByteBot, ByteBeta und per /admin-servers freigegebenen Servern.
            const adminHere = await isAdminGuild(guild.id);
            await registerCommandsOnGuild({
              rest,
              guildId: guild.id,
              applicationId: this.client.user!.id,
              commands: this.commandsByName.filter(c => adminHere || !c.ownerOnly).map(c => c.slashCommand),
            });
          }),
          // Remove commands registered on bot (if they exist)
          rest.put(Routes.applicationCommands(this.client.user!.id), {body: []}),
        ],
        );
      }

      this.client.user!.setPresence(presence);
      setAutoplayClient(this.client);
      startPanel(this.client);

      // Gespeicherte Warteschlangen nach einem Neustart fortsetzen.
      try {
        const playerManager = container.get<PlayerManager>(TYPES.Managers.Player);
        const persistence = new QueuePersistence(
          playerManager,
          container.get<SessionPlayer>(TYPES.Services.SessionPlayer),
        );
        persistence.start();
        setTimeout(() => {
          persistence.restore(this.client).catch((error: unknown) => {
            console.error(`Wiederherstellen der Warteschlangen fehlgeschlagen: ${sanitizeErrorForLog(error)}`);
          }).finally(() => {
            startRadioSupervisor(this.client, playerManager);
            new RestartCoordinator(playerManager, persistence).start();
          });
        }, 1000);
      } catch (error: unknown) {
        console.error(`Speichern der Warteschlangen nicht verfügbar: ${sanitizeErrorForLog(error)}`);
      }

      spinner.succeed(`Ready! Invite the bot with https://discordapp.com/oauth2/authorize?client_id=${this.client.user?.id ?? ''}&scope=bot%20applications.commands&permissions=${BOT_INVITE_PERMISSIONS}`);
    });

    this.client.on('error', console.error);
    this.client.on('debug', debug);

    this.client.on('guildCreate', handleGuildCreate);
    this.client.on('guildDelete', async guild => {
      if (ownLeaves.delete(guild.id) || !guild.available) {
        return;
      }

      await notifyOwner(this.client, `🚪 Ich wurde vom Server **${guild.name}** (\`${guild.id}\`) entfernt.`);
    });
    this.client.on('voiceStateUpdate', handleVoiceStateUpdate);
    // Discord reuses login presence when a reconnect requires a new Identify.
    this.client.options.presence = presence;
    await this.client.login();
  }
}
