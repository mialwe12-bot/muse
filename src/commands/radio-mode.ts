import {ChatInputCommandInteraction} from 'discord.js';
import {SlashCommandBuilder} from '@discordjs/builders';
import {inject, injectable} from 'inversify';
import Command from './index.js';
import {TYPES} from '../types.js';
import PlayerManager from '../managers/player.js';
import {checkRadios} from '../services/radio-supervisor.js';
import {isOwner} from '../utils/access.js';
import {notice} from '../utils/embeds.js';
import {getGuildExtras} from '../utils/guild-extras.js';
import {DEFAULT_RADIO_SEED, getRadioMode, setRadioMode} from '../utils/radio-mode.js';

@injectable()
export default class implements Command {
  public readonly ownerOnly = true;

  public readonly slashCommand = new SlashCommandBuilder()
    .setName('radio-mode')
    .setDescription('Nur-Radio-Modus für alle Server: Songs wünschen kann nur noch der Bot-Besitzer')
    .setDefaultMemberPermissions(0)
    .setDMPermission(false)
    .addSubcommand(sub => sub
      .setName('on')
      .setDescription('normalen Modus abschalten, überall nur noch Radio spielen')
      .addStringOption(option => option
        .setName('seed')
        .setDescription('Song, Suchbegriff oder Link als Startpunkt für Server ohne eigenen Startpunkt')
        .setMaxLength(200)))
    .addSubcommand(sub => sub
      .setName('off')
      .setDescription('zurück zum normalen Modus'))
    .addSubcommand(sub => sub
      .setName('status')
      .setDescription('zeigt, ob der Modus an ist und welche Server ein Radio haben'));

  constructor(@inject(TYPES.Managers.Player) private readonly playerManager: PlayerManager) {}

  public async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!isOwner(interaction.user.id)) {
      throw new Error('das darf nur der Bot-Besitzer');
    }

    const subcommand = interaction.options.getSubcommand();
    const previous = await getRadioMode();
    if (subcommand === 'on') {
      await setRadioMode({enabled: true, seed: interaction.options.getString('seed')?.trim() || previous.seed});
    } else if (subcommand === 'off') {
      await setRadioMode({...previous, enabled: false});
    }

    const mode = await getRadioMode();
    const servers = await Promise.all(interaction.client.guilds.cache.map(async guild => {
      const {radioChannelId} = await getGuildExtras(guild.id);
      // Kanal-Erwähnungen funktionieren nur auf dem eigenen Server, deshalb der Name.
      const channel = radioChannelId ? guild.channels.cache.get(radioChannelId) : undefined;
      return channel ? `📻 **${guild.name}** – ${channel.name}` : `➖ **${guild.name}** – kein Radio-Kanal`;
    }));

    const description = [
      mode.enabled
        ? 'Songs wünschen und steuern kannst nur noch du. Machst du irgendwo `/play`, spiele ich deine Songs und gehe danach zurück ins Radio.'
        : 'Alle können wieder `/play` benutzen.',
      ...(mode.enabled ? [`Startpunkt: „${mode.seed ?? DEFAULT_RADIO_SEED}“`] : []),
      '',
      ...servers.sort((a, b) => a.localeCompare(b)),
      '',
      'Radio-Kanal eines Servers festlegen: dort `/config set-radio`',
    ].join('\n');
    await interaction.reply({
      embeds: [notice(mode.enabled ? 'success' : 'info', `📻 Nur-Radio-Modus ist ${mode.enabled ? 'an' : 'aus'}`, description)],
      ephemeral: true,
      allowedMentions: {parse: []},
    });

    if (subcommand === 'on') {
      await checkRadios(interaction.client, this.playerManager, true);
    }
  }
}
