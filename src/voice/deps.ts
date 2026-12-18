/** Structural dependencies of the voice backend, so tests can inject fakes and the server wires real services. */
import type { ChannelServices } from "../channels/services.ts";

/** Voice reads and updates channels only through the channel services (the same ones the routes use). */
export type VoiceChannels = ChannelServices;
