import { LiveOutbound } from './LiveOutbound'

/* Everything that could leave this device, on its own page: build a preview, read the payload, approve or revoke, audit. */
export function OutboundScreen() {
  return <LiveOutbound />
}
