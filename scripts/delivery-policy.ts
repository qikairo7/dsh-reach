export function allowDelivery(eligible: boolean, current: boolean, fullRequired: boolean, fullVerified: boolean, mainReady: boolean) {
  return eligible && current && (!fullRequired || fullVerified) && mainReady;
}
