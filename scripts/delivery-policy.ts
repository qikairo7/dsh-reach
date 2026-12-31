export function greenZoneAuthorized(eligible: boolean, redLine: boolean) {
  return eligible && !redLine;
}

export function allowDelivery(
  eligible: boolean,
  redLine: boolean,
  reviewed: boolean,
  current: boolean,
  fullRequired: boolean,
  fullVerified: boolean,
  mainReady: boolean,
) {
  return greenZoneAuthorized(eligible, redLine) && reviewed && current && (!fullRequired || fullVerified) && mainReady;
}
