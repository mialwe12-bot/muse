import getYouTubeID from 'get-youtube-id';
import {EmbedBuilder} from 'discord.js';
import type Player from '../services/player.js';
import {MediaSource, STATUS, type QueuedSong} from '../services/player-types.js';
import getProgressBar from './get-progress-bar.js';
import {prettyTime} from './time.js';
import {truncate} from './string.js';
import {customProgressBar, emoji} from './custom-emojis.js';
import {jellyfinDisplayUrl, maskSecrets} from './jellyfin.js';

/** Kein API-Key im Chat: Jellyfin-Detailseite oder Link ohne Schlüssel. */
const publicLink = (url: string): string | null => {
  const jellyfin = jellyfinDisplayUrl(url);
  if (jellyfin) {
    return jellyfin;
  }

  return maskSecrets(url) === url ? url : null;
};

const getMaxSongTitleLength = (title: string) => {
  // eslint-disable-next-line no-control-regex
  const nonASCII = /[^\x00-\x7F]+/;
  return nonASCII.test(title) ? 28 : 48;
};

const getSongTitle = ({title, url, offset, source}: QueuedSong, shouldTruncate = false) => {
  const cleanSongTitle = source === MediaSource.HLS ? title : title.replace(/\[.*\]/, '').trim();
  const songTitle = truncate(cleanSongTitle, shouldTruncate ? getMaxSongTitleLength(cleanSongTitle) : 256);

  if (source === MediaSource.SoundCloud || source === MediaSource.HLS) {
    // Keep long share parameters in the playable URL without overflowing Discord embeds.
    const link = source === MediaSource.HLS ? publicLink(url) : url;
    return !link || link.length > 1024 ? songTitle : `[${songTitle}](${link})`;
  }

  if (url.startsWith('ytsearch1:')) {
    // Ersatz-Song, der erst beim Abspielen auf YouTube gesucht wird.
    return songTitle;
  }

  const youtubeId = url.length === 11 ? url : getYouTubeID(url) ?? '';

  return `[${songTitle}](https://www.youtube.com/watch?v=${youtubeId}${offset === 0 ? '' : '&t=' + String(offset)})`;
};

const setBoundedFooter = (message: EmbedBuilder, text: string) => {
  const {title = '', description = '', fields = []} = message.data;
  const contentLength = title.length + description.length
    + fields.reduce((total, field) => total + field.name.length + field.value.length, 0);
  // Discord also limits the combined text of an embed to 6000 characters.
  message.setFooter({text: truncate(text, Math.min(2048, 6000 - contentLength))});
};

const getQueueInfo = (player: Player) => {
  const queueSize = player.queueSize();
  if (queueSize === 0) {
    return '-';
  }

  return queueSize === 1 ? '1 Song' : `${queueSize} Songs`;
};

const getPlayerUI = (player: Player) => {
  const song = player.getCurrent();

  if (!song) {
    return '';
  }

  const position = player.getPosition();
  const button = player.status === STATUS.PLAYING ? emoji('equalizer', '⏹️') : emoji('pause', '▶️');
  // Ninety-one narrow rail positions fit in about the same visual width as the
  // original ten-glyph bar, while allowing five-second motion on most songs.
  const progressBar = customProgressBar(song.isLive ? 1 : position / song.length) ?? getProgressBar(91, position / song.length);
  const elapsedTime = song.isLive ? 'live' : `${prettyTime(position)}/${prettyTime(song.length)}`;
  const loop = player.loopCurrentSong ? emoji('loop_one', '🔂') : player.loopCurrentQueue ? emoji('loop', '🔁') : '';
  const vol: string = typeof player.getVolume() === 'number' ? `${player.getVolume()!}%` : '';
  // Keep the slider outside inline code so Discord renders its emoji and rail
  // graphically, matching the original Muse playback UI.
  const volume = player.getVolume();
  const speaker = emoji(volume === 0 ? 'mute' : volume < 50 ? 'volume_low' : 'volume_high', '🔉');
  return `${button} ${progressBar} \`[${elapsedTime}]\`${speaker} ${vol} ${loop}`;
};

export const buildPlayingMessageEmbed = (player: Player): EmbedBuilder => {
  const currentlyPlaying = player.getCurrent();

  if (!currentlyPlaying) {
    throw new Error('Kein laufender Song gefunden');
  }

  const {artist, thumbnailUrl, requestedBy} = currentlyPlaying;
  const message = new EmbedBuilder();
  message
    .setColor(player.status === STATUS.PLAYING ? 'DarkGreen' : 'DarkRed')
    .setTitle(player.status === STATUS.PLAYING ? 'Läuft gerade' : 'Pausiert')
    .setDescription(`
      **${getSongTitle(currentlyPlaying)}**
      Gewünscht von: <@${requestedBy}>\n
      ${getPlayerUI(player)}
    `);
  setBoundedFooter(message, `Quelle: ${artist}`);

  if (thumbnailUrl) {
    message.setThumbnail(thumbnailUrl);
  }

  return message;
};

export const buildQueueEmbed = (player: Player, page: number, pageSize: number): EmbedBuilder => {
  if (page < 1) {
    throw new Error('die Seite muss mindestens 1 sein');
  }

  const currentlyPlaying = player.getCurrent();

  if (!currentlyPlaying) {
    throw new Error('die Warteschlange ist leer');
  }

  const queueSize = player.queueSize();
  const maxQueuePage = Math.max(1, Math.ceil(queueSize / pageSize));

  if (page > maxQueuePage) {
    throw new Error('so lang ist die Warteschlange nicht');
  }

  const queuePageBegin = (page - 1) * pageSize;
  const queuePageEnd = queuePageBegin + pageSize;
  const queuedSongs = player
    .getQueue()
    .slice(queuePageBegin, queuePageEnd)
    .map((song, index) => {
      const songNumber = index + 1 + queuePageBegin;
      const duration = song.isLive ? 'live' : prettyTime(song.length);

      return `\`${songNumber}.\` ${getSongTitle(song, true)} \`[${duration}]\``;
    });

  const {artist, thumbnailUrl, playlist, requestedBy} = currentlyPlaying;
  const playlistTitle = playlist ? `(${playlist.title})` : '';
  const totalLength = player.getQueue().reduce((accumulator, current) => accumulator + current.length, 0);

  const message = new EmbedBuilder();

  let description = `**${getSongTitle(currentlyPlaying)}**\n`;
  description += `Gewünscht von: <@${requestedBy}>\n\n`;
  description += `${getPlayerUI(player)}\n\n`;

  if (player.getQueue().length > 0) {
    description += '**Als Nächstes:**\n';
    for (const [index, song] of queuedSongs.entries()) {
      // Leave room for a useful hint instead of rejecting the entire /queue response.
      const overflowMessage = `… ${queuedSongs.length - index} weitere auf dieser Seite; nutze eine kleinere page-size, um sie zu sehen.`;
      if (description.length + song.length + 1 + overflowMessage.length > 4096) {
        description += overflowMessage;
        break;
      }

      description += `${song}\n`;
    }
  }

  message
    .setTitle(player.status === STATUS.PLAYING ? `Läuft gerade ${player.loopCurrentSong ? '(Wiederholung an)' : ''}` : 'Warteschlange')
    .setColor(player.status === STATUS.PLAYING ? 'DarkGreen' : 'NotQuiteBlack')
    .setDescription(description)
    .addFields([{name: 'In der Warteschlange', value: getQueueInfo(player), inline: true}, {
      name: 'Gesamtlänge', value: `${totalLength > 0 ? prettyTime(totalLength) : '-'}`, inline: true,
    }, {name: 'Seite', value: `${page} von ${maxQueuePage}`, inline: true}]);
  setBoundedFooter(message, `Quelle: ${artist} ${playlistTitle}`);

  if (thumbnailUrl) {
    message.setThumbnail(thumbnailUrl);
  }

  return message;
};
