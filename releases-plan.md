<!-- Releases' Atlas plan: plain-language lines only; Atlas generates the facts. Update it with releases-project-state.md. -->

# Atlas Plan

## Now

This repo is the public update feed for JAMARQ's desktop apps. Each app publishes a small file here that tells installed copies where the newest installer is. It works and needs no daily care.

A private feed with signed updates, for every app on Mac and Windows, runs beside it. Atlas is the first app on it, published on 23 December. A release for both computers now needs one Touch ID.

The other open items are small tidy-ups, and one first release is waiting on you.

### Your next steps

1. Release Modlist Launcher for the first time: run its Release workflow on main, which tags the version and makes a draft, then review the draft and publish it. The workflow and the publishing App's access are already in place.
2. Rebuild the signing helper once, so a release can be signed with one Touch ID.
3. For the private feed, you will be asked before each key is created and before anything is published.

### Open decisions

- **Frozen feeds:** Studio, Pulse and Vaexbot feeds stay frozen as parked apps. Default: unchanged.
- **Retired suite releases:** kept as they are. Default: unchanged.

## Next

First the Modlist Launcher release, then correcting this repo's entry in the registry so it names the right callers. Then a small guard, so an older version can never replace a newer one on the feed. Last, adding Vaexil Studio's feed, which waits on Vaexil Studio's first release and needs nothing before then.

## Roadmap

New apps join the feed as they reach their first release, one entry each. Nothing else is planned.

## Reference

- **This plan** holds plain words only. Versions, cards, history and the stack are shown from their own sources.
- **No token needed:** installed apps read the newest-file address without signing in.
