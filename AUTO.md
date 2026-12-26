# P2P Messenger — automatic signaling (beta)

The new index.html uses the same GitHub Pages hosting and does not need a custom backend. The original manual Offer/Answer implementation is available at manual.html.

## Two-device test

1. Open the new page via HTTPS in two separate browser profiles or on two devices. Do not just open two tabs of the same profile: they share one local identity.
2. On each device enter its phone number in international format.
3. Open My profile, copy its contact code or show its QR. Exchange both contact cards once through a trusted channel.
4. On each device add the other contact, independently compare the displayed fingerprint with the other device, and confirm it.
5. Wait for signaling: online on both devices. Select the contact by phone number and click Connect on one device. The trusted recipient accepts the signal automatically while its page is open.
6. Wait for P2P: online and exchange messages. Either user can disconnect. Try calling again, calling simultaneously, or disabling the network.

No phone lookup directory or SMS verification exists. Numbers are local labels, not proof of ownership. The contact code contains the phone number, a random mailbox, and the public key; share it only with people you intend to add. If a browser profile is wiped or a key changes, contacts must remove the old key and verify the new card.

## Transport and threat model

The public EMQX MQTT broker (wss://broker.emqx.io:8084/mqtt) transports non-retained, QoS-1 encrypted signaling while both pages are open. MQTT is NOT a chat transport. It sees connection metadata and random mailbox identifiers, not phone numbers or plaintext SDP. The broker is for testing, is not trusted or controlled by us, and may be unavailable, block or replay traffic. No offline delivery is promised. MQTT and QR dependencies are version-pinned with SRI.
Signaling uses pinned P-256 ECDH public keys, HKDF-SHA-256, AES-256-GCM with random 96-bit IVs and authenticated routing identifiers, and short-lived signaling packets with session IDs and replay suppression in memory. Private keys are non-extractable Web Crypto keys persisted in IndexedDB. This is not an audited protocol and does not offer signaling forward secrecy or protection against a compromised website/browser. The user must verify contact fingerprints. WebRTC DataChannel uses DTLS; only text messages are currently supported.
ICE uses STUN only. Some NATs or blocked networks require TURN; no TURN credentials are embedded. The app fails visibly if no ICE candidates exist. For reliable production use, a controlled signaling service and TURN infrastructure would be needed. Do not use the experimental public relay or this beta for sensitive/operational communication.

Unit tests: node --test protocol.test.mjs

For local testing: `git clone -b dev https://github.com/6cnk7zcn4p-lgtm/P2P-messenger.git`, `cd P2P-messenger`, `python3 -m http.server 8000`, then open `http://localhost:8000/` in two separate profiles. A remote device needs an HTTPS-hosted preview; a LAN HTTP URL is generally not a secure context.
