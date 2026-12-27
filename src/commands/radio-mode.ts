import {ChannelType, ChatInputCommandInteraction, PermissionFlagsBits} from 'discord.js';
import {SlashCommandBuilder} from '@discordjs/builders';
import {inject, injectable} from 'inversify';
import Command from './index.js';
import {TYPES} from '../types.js';
import PlayerManager from '../managers/player.js';
import {checkRadio} from '../services/radio-supervisor.js';
import {isOwner} from '../utils/access.js';
import {notice} from '../utils/embeds.js';
import {getGuildExtras, updateGuildExtras} from '../utils/guild-extras.js';
import {DEFAULT_RADIO_SEED, isRadioOnly} from '../utils/radio-mode.js';

@injectable()
export default class implements Command {
  public readonly slashCommand = new SlashCommandBuilder()
    .setName('radio-mode')
    .setDescription('Nur-Radio-Modus für diesen Server: /play und Steuerung abschalten (nur Administratoren)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addSubcommand(sub => sub
      .setName('on')
      .setDescription('normalen Modus abschalten, hier nur noch Radio spielen')
      .addChannelOption(option => option
        .setName('channel')
        .setDescription('Sprachkanal für das Radio (leer = bisheriger Radio-Kanal)')
        .addChannelTypes(ChannelType.GuildVoice))
      .addStringOption(option => option
        .setName('seed')
        .setDescription('Song, Suchbegriff oder Link als Startpunkt')
        .setMaxLength(200)))
    .addSubcommand(sub => sub
      .setName('off')
      .setDescription('zurück zum normalen Modus'))
    .addSubcommand(sub => sub
      .setName('status')
      .setDescription('zeigt, ob der Nur-Radio-Modus hier an ist'));

  constructor(@inject(TYPES.Managers.Player) private readonly playerManager: PlayerManager) {}

  public async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    // Server können Befehls-Rechte selbst lockern, deshalb hier noch einmal prüfen.
    if (!isOwner(interaction.user.id) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      throw new Error('das dürfen nur Administratoren dieses Servers');
    }

    const guild = interaction.guild!;
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'on') {
      const {radioChannelId, radioSeed} = await getGuildExtras(guild.id);
      const channelId = interaction.options.getChannel('channel')?.id ?? radioChannelId;
      const channel = channelId ? guild.channels.cache.get(channelId) : undefined;
      if (channel?.type !== ChannelType.GuildVoice) {
        throw new Error('wähle bei `channel` den Sprachkanal für das Radio aus');
      }

      if (!channel.joinable) {
        throw new Error(`ich darf <#${channel.id}> nicht beitreten, prüfe dort meine Rechte`);
      }

      const seed = interaction.options.getString('seed')?.trim();
      await updateGuildExtras(guild.id, {radioOnly: true, radioChannelId: channel.id, radioSeed: seed ? seed : radioSeed});
    } else if (subcommand === 'off') {
      await updateGuildExtras(guild.id, {radioOnly: undefined});
    }

    const enabled = await isRadioOnly(guild.id);
    const {radioChannelId, radioSeed} = await getGuildExtras(guild.id);
    await interaction.reply({
      embeds: [notice(enabled ? 'success' : 'info', `📻 Nur-Radio-Modus ist ${enabled ? 'an' : 'aus'}`, enabled
        ? `Ich spiele durchgehend Radio in <#${radioChannelId!}> (Startpunkt: „${radioSeed ?? DEFAULT_RADIO_SEED}“). \`/play\` und die Steuerung sind für alle abgeschaltet, auch für Administratoren. Ausnahme ist nur der Bot-Besitzer.`
        : 'Alle können `/play` normal benutzen.')],
      ephemeral: true,
      allowedMentions: {parse: []},
    });

    if (subcommand === 'on') {
      await checkRadio(guild, this.playerManager, true);
    }
  }
}
