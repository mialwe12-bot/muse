/*
 * Merkt sich, ob gerade auf einen Neustart gewartet wird (siehe
 * services/restart-coordinator.ts). Eigene Datei ohne Importe, damit auch
 * Player, Radio und Befehle sie ohne Import-Kreis abfragen können.
 */

let restarting = false;

export const isRestarting = (): boolean => restarting;

export const setRestarting = (value: boolean): void => {
  restarting = value;
};

export const RESTART_NOTICE = 'Ich starte gleich neu, sobald die laufenden Songs zu Ende sind. Danach geht es automatisch weiter.';
