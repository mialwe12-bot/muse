#!/bin/bash
# Startet den Bot so, dass Stoppen und Neustarten im Pelican-Panel erst die
# laufenden Songs und die Ansage abwartet (siehe services/restart-coordinator.ts).
#
# Startbefehl im Panel: ...; bash src/scripts/start.sh
# Stopp-Befehl im Egg: stop
# (Nicht ^C: Nach einem Signal beendet Pelican den Container schon nach
# 10 Sekunden hart, nach einem Konsolenbefehl erst nach 10 Minuten.)
#
# Signale gehen im Container an alle Prozesse auf einmal. Yarn und ffmpeg würden
# dabei sofort beendet, deshalb läuft der Bot in einer eigenen Sitzung, und nur
# dieses Skript nimmt sie an.
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1

DATA="${DATA_DIR:-data}"
COMMAND=("$@")
[ ${#COMMAND[@]} -eq 0 ] && COMMAND=(yarn start)
# Etwas weniger als die 10 Minuten, nach denen Pelican hart beendet.
MAX_WAIT="${RESTART_MAX_WAIT:-540}"
# Meldet sich der Bot so lange nicht, startet er noch oder hängt.
ANSWER_TIMEOUT="${RESTART_ANSWER_TIMEOUT:-10}"

mkdir -p "$DATA"
rm -f "$DATA/restart-request.json" "$DATA/restart-status"
since=
line=

request_stop() {
  [ -n "$since" ] && return
  since=$SECONDS
  echo "Stopp angefordert: warte auf das Ende der laufenden Songs (höchstens $((MAX_WAIT / 60)) Minuten)."
  printf '{"mode":"exit","maxWaitSeconds":%d}\n' "$MAX_WAIT" > "$DATA/restart-request.json.tmp"
  mv "$DATA/restart-request.json.tmp" "$DATA/restart-request.json"
}

trap request_stop INT TERM
setsid "${COMMAND[@]}" &
bot=$!

while kill -0 "$bot" 2>/dev/null; do
  # Wartet höchstens eine Sekunde auf eine Eingabe in der Konsole.
  # Läuft die Zeit mitten in der Eingabe ab, kommt der Rest beim nächsten Mal.
  part=
  read -r -t 1 part
  result=$?
  line="$line$part"
  if [ "$result" -eq 0 ]; then
    [ "${line%$'\r'}" = stop ] && request_stop
    line=
  elif [ "$result" -le 128 ]; then
    # Keine Konsole angeschlossen: read kehrt sofort zurück.
    sleep 1
  fi
  if [ -n "$since" ] && [ ! -s "$DATA/restart-status" ] && [ $((SECONDS - since)) -ge "$ANSWER_TIMEOUT" ]; then
    echo "Der Bot antwortet nicht, beende ihn direkt."
    kill -TERM -- "-$bot" 2>/dev/null
    sleep 3
    kill -KILL -- "-$bot" 2>/dev/null
    break
  fi
done

wait "$bot"
exit $?
