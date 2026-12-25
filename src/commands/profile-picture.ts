import {Attachment, ChatInputCommandInteraction, DiscordAPIError, PermissionFlagsBits} from 'discord.js';
import {SlashCommandBuilder} from '@discordjs/builders';
import {injectable} from 'inversify';
import Command from './index.js';
import {notice} from '../utils/embeds.js';

const MAX_BYTES = 8 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;

/** Am Inhalt erkennen: Dateiname und Content-Type kommen vom Nutzer. */
const imageType = (data: Buffer): string | null => {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) {
    return 'image/png';
  }

  if (data.subarray(0, 3).equals(Buffer.from([0xFF, 0xD8, 0xFF]))) {
    return 'image/jpeg';
  }

  return /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1')) ? 'image/gif' : null;
};

const toDataUri = async (attachment: Attachment): Promise<string> => {
  if (attachment.size > MAX_BYTES) {
    throw new Error('das Bild ist zu groß, höchstens 8 MB');
  }

  const response = await fetch(attachment.url, {signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)}).catch(() => null);
  if (!response?.ok) {
    throw new Error('das Bild ließ sich nicht herunterladen, versuch es noch einmal');
  }

  const data = Buffer.from(await response.arrayBuffer());
  const type = imageType(data);
  if (!type) {
    throw new Error('das ist kein PNG-, JPG- oder GIF-Bild');
  }

  return `data:${type};base64,${data.toString('base64')}`;
};

/** Eigenes Profilbild des Bots pro Server. Discord speichert es, der Bot muss sich nichts merken. */
@injectable()
export default class implements Command {
  public readonly slashCommand = new SlashCommandBuilder()
    .setName('profile-picture')
    .setDescription('Profilbild des Bots auf diesem Server ändern')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild.toString())
    .setDMPermission(false)
    .addSubcommand(sub => sub
      .setName('set')
      .setDescription('eigenes Bild hochladen (gilt nur auf diesem Server)')
      .addAttachmentOption(option => option
        .setName('image')
        .setDescription('PNG, JPG oder GIF, am besten quadratisch, höchstens 8 MB')
        .setRequired(true)))
    .addSubcommand(sub => sub
      .setName('reset')
      .setDescription('wieder das normale Profilbild benutzen'));

  public async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const guild = interaction.guild!;
    await interaction.deferReply({ephemeral: true});

    const isReset = interaction.options.getSubcommand() === 'reset';
    const avatar = isReset ? null : await toDataUri(interaction.options.getAttachment('image', true));

    try {
      const member = await guild.members.editMe({avatar, reason: `Profilbild geändert von ${interaction.user.tag}`});
      console.log(`Profile picture ${isReset ? 'reset' : 'changed'} in guild ${guild.id} by user ${interaction.user.id}.`);

      const embed = isReset
        ? notice('success', '✅ Profilbild zurückgesetzt', 'Ich benutze hier wieder mein normales Profilbild.')
        : notice('success', '✅ Profilbild geändert', 'Es gilt nur auf diesem Server. Zurück geht es mit `/profile-picture reset`.');
      await interaction.editReply({embeds: [embed.setThumbnail(member.displayAvatarURL({size: 256}))]});
    } catch (error: unknown) {
      if (!(error instanceof DiscordAPIError)) {
        throw error;
      }

      console.warn(`Profile picture change failed in guild ${guild.id}: ${error.message}`);
      throw new Error(/RATE_LIMIT|too fast|too many/i.test(`${error.message} ${JSON.stringify(error.rawError)}`)
        ? 'das Profilbild wurde zu oft geändert. Warte ein paar Minuten und versuch es noch einmal'
        : 'Discord hat das Bild abgelehnt. Versuch ein anderes, am besten ein quadratisches PNG oder JPG');
    }
  }
}
