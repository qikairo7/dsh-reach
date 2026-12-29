export function allowDelivery(
  eligible: boolean,
  reviewed: boolean,
  current: boolean,
  fullRequired: boolean,
  fullVerified: boolean,
  mainReady: boolean,
) {
  return eligible && reviewed && current && (!fullRequired || fullVerified) && mainReady;
}
