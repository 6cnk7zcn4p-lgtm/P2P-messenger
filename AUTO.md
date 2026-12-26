# P2P Messenger — nickname-based signaling (beta)

Open index.html on HTTPS. Use separate browser profiles or separate devices. Each creates a nickname (ASCII lowercase, 3–24 characters; case-insensitive). The old phone-label identity is not loaded or published by the new build. Its storage remains separate. The legacy manual RTC mode is at manual.html.

1. Both users choose distinct nicknames and wait for signaling: online.
2. One enters the other's nickname and chooses Connect. The public MQTT broker delivers a discovery request to the nickname rendezvous topic of the receiving browser.
3. For a first contact, the caller confirms trust in the returned key. Verify fingerprints via a trusted channel if identity matters. No QR or contact list exchange needed.
4. The receiver sees the caller's nickname and chooses Accept or Decline. Automatic encrypted Offer/Answer exchange follows. For subsequent contacts a previously accepted key must match. P2P online means the DataChannel actually opened.
5. Send a message. Only WebRTC DataChannel carries chat messages; MQTT is only for discovery and signaling. Try disconnect and redial.

Nicknames are public rendezvous names, **not authenticated or globally reserved accounts**. A duplicate online nickname may produce multiple replies; first-contact discovery rejects multiple replies seen during the short collection window. A malicious relay can suppress messages or impersonate an unverified first contact. Saved keys are pinned on the local device; key change is rejected until the user explicitly forgets the old key. Private ECDH keys are stored non-extractably in IndexedDB. Public keys/opaque random mailbox IDs are visible to MQTT. SDP and nickname cards in responses are encrypted using P-256 ECDH / HKDF-SHA-256 / AES-256-GCM with random IVs, short-lived packet IDs, session IDs, and replay suppression in memory. No phone number required. This is a beta, not an audited secure protocol; do not use it for sensitive/operational communications. Both users must be online with the page running; no offline or background notifications. STUN only: some networks need TURN; no relay of the chat is implemented. Loss of P2P still requires a new dial; short disruptions may recover via ICE automatically.

Test: node --test protocol.test.mjs

UI/state-machine simulation (mock browser, MQTT and RTC): `node --experimental-vm-modules ui-smoke.cjs`. A separate live MQTT smoke run validated nickname discovery, incoming identity fields and encrypted offer/answer transfer; real WebRTC between devices still needs testing.
