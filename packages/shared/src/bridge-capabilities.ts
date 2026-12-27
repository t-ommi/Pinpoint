// Capability gate for the annotation-tools Bridge messages (Req 9.3, 16.16, 19.7). Each Bridge
// endpoint keeps one gate per peer. The gate records whether the peer's `capabilities` message
// arrived and allows the other new message types only after that, so an mvp peer never receives
// a type it does not know except the single `capabilities` announcement. mvp message types and
// `capabilities` itself are always allowed. The gate posts nothing; the endpoint asks `canSend`
// before posting.
import {
  isMarkupBridgeMessageType,
  type BridgeMessage,
  type BridgeMessageType,
  type BridgePayload,
} from "./bridge";

export interface CapabilityGate {
  /** Records an accepted incoming message. Only `capabilities` changes the gate. */
  receive(message: BridgeMessage): void;
  /** Whether the peer's `capabilities` message has arrived since creation or the last `reset`. */
  hasPeerCapabilities(): boolean;
  /** The peer's last `capabilities` payload, or `null` before it arrived. */
  peerCapabilities(): BridgePayload<"capabilities"> | null;
  /** Whether a message of `type` may be sent to the peer now. */
  canSend(type: BridgeMessageType): boolean;
  /** Forgets the peer's capabilities, for a new handshake with a possibly different peer. */
  reset(): void;
}

export function createCapabilityGate(): CapabilityGate {
  let peer: BridgePayload<"capabilities"> | null = null;
  return {
    receive(message) {
      if (message.type === "capabilities") peer = message.payload;
    },
    hasPeerCapabilities: () => peer !== null,
    peerCapabilities: () => peer,
    canSend(type) {
      if (type === "capabilities" || !isMarkupBridgeMessageType(type)) return true;
      return peer !== null;
    },
    reset() {
      peer = null;
    },
  };
}
