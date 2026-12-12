# Music Live

**Experimental source release** · Ruslan Nazarov

Keep manual playback buttons and a separate conversation within reach in a Firefox popup.

## Architecture

An extension background page coordinates PKCE and playback commands. A separate client sends only the typed conversation to the chosen AI endpoint. The dialogue cannot issue playback commands.

## Author contribution

Ruslan Nazarov defined the compact manual controls and dialogue isolation requirement. AI tools assisted with implementation, review and documentation.

## Build and run

Load Firefox/manifest.json at about:debugging. For regular installation package its directory as the root of an XPI and obtain Mozilla signing. Run npm test.

## Provider configuration

Use your Spotify Client ID and the redirect shown in the options. Spotify uses PKCE. AI options accept a user-controlled OpenAI Responses key or your own loopback Responses-compatible AI Hub, with model choice. Credentials live in memory for the browser session.

## Verification

All six Node tests passed with mocked endpoints, including popup resources, PKCE, session isolation and dialogue boundaries.

## Limitations

Use only your own text in the dialogue. Do not paste Spotify content. Service access, extension signing and real accounts are unverified.

## Rights

© 2026 Ruslan Nazarov. [All Rights Reserved](LICENSE). Third-party and previously licensed components retain their terms.

Browser APIs and a project SVG icon. This independent prototype includes no Spotify media, branding assets or SDK.
