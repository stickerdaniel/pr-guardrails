## Highlights

- **Easy Apply end to end.** `submit_easy_apply` fills and sends a form when confirmed. ([#1427](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1427) by @shbernal)
- **Sign in from the chat.** Docker users log in to LinkedIn inside Claude Desktop. ([#1534](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1534) by @stickerdaniel)
- **Busy servers stay up.** A fresh tab after each call keeps renderer memory flat. ([#1583](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1583) by @jagajaga)

## Features

- New `submit_easy_apply` tool answers an Easy Apply form and sends it when confirmed. ([#1427](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1427) by @shbernal)
- Add optional chronological and relevance sorting to post searches. ([#1507](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1507) by @arthur-c)
- `search_jobs` takes `start` to continue a search from where an earlier call stopped. ([#1521](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1521) by @shbernal)
- get_inbox, get_conversation and search_conversations name the zone of message times. ([#1524](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1524) by @donejeh)
- get_feed takes max_scrolls to cap how far it scrolls the feed. ([#1530](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1530) by @ConnorMoss02)
- Docker users sign in to LinkedIn in the chat, in Claude Desktop and other MCP App hosts. ([#1534](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1534) by @stickerdaniel)
- Several clients can open a LinkedIn login at once, and the first sign-in is used by all. ([#1537](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1537) by @stickerdaniel)
- The Easy Apply form tools now read and answer the dialog that a button opens. ([#1577](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1577) by @shbernal)
- New `save_job` tool saves a job posting to your saved jobs. ([#1580](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1580) by @shbernal)

<details>
<summary><b>Bug Fixes (19)</b></summary>

- Cookie export and import skip non-LinkedIn domains and refuse a session without li_at. ([#599](https://github.com/stickerdaniel/linkedin-mcp-server/pull/599) by @shixi-li)
- Write local notes and state files as UTF-8 instead of the locale code page. ([#1511](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1511) by @kun654)
- search_jobs with easy_apply asks for Easy Apply jobs, not jobs with under 10 applicants. ([#1523](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1523) by @donejeh)
- --import-from-browser opera finds Opera One profiles, which live under Default/. ([#1525](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1525) by @donejeh)
- search_conversations waits for its results instead of returning LinkedIn's empty state. ([#1526](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1526) by @donejeh)
- A bare company slug shaped like a LinkedIn host, such as `linkedin.com`, is accepted. ([#1544](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1544) by @stickerdaniel)
- One malformed link no longer fails a whole section read or a job apply lookup. ([#1545](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1545) by @stickerdaniel)
- A mount point holding a carriage return no longer hides where the profile is stored. ([#1546](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1546) by @stickerdaniel)
- Installer output now redacts a download URL glued to other text. ([#1547](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1547) by @stickerdaniel)
- Conversation tools refuse an encoded short link as thread_id before opening a browser. ([#1552](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1552) by @stickerdaniel)
- get_person_profile returns every skill instead of only the first ten or so. ([#1562](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1562) by @CodeSmithCeo)
- get_person_profile waits for the main page's About, Activity and other cards to load. ([#1569](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1569) by @CodeSmithCeo)
- The --log-level and --transport options accept any case, as LOG_LEVEL and TRANSPORT do. ([#1570](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1570) by @stickerdaniel)
- search_conversations refuses blank keywords before opening the browser. ([#1576](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1576) by @ConnorMoss02)
- get_company_posts and the profile posts sections return captured post permalinks. ([#1579](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1579) by @shbernal)
- Renew tabs between calls to limit memory growth, except in macOS windowless mode. ([#1583](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1583) by @jagajaga)
- A cancel during cleanup of a failed browser start ends as a cancel, not NetworkError. ([#1585](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1585) by @stickerdaniel)
- send_message finds the profile's Message button when its top card holds a nested section. ([#1586](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1586) by @stickerdaniel)
- A slow feed at startup no longer discards a working session and asks for a new login. ([#1587](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1587) by @stickerdaniel)

</details>

## Install or update

> [!TIP]
> New here? The [README](https://github.com/stickerdaniel/linkedin-mcp-server#readme) covers setup.

### Update with uvx

Clients configured with `mcp-server-linkedin@latest` pick up v4.32.0 on their next start. To pin this release, use `mcp-server-linkedin@4.32.0` instead.

### Update with the MCP Bundle

For Claude Desktop, download [linkedin-mcp-server-v4.32.0.mcpb](https://github.com/stickerdaniel/linkedin-mcp-server/releases/download/v4.32.0/linkedin-mcp-server-v4.32.0.mcpb) and open it to install or update. Bundles do not update themselves, so repeat this for every release.

### Update the Codex or Claude Code plugin

Codex picks up v4.32.0 of the plugin in the background on its next start. In Claude Code, run this and restart:

```bash
claude plugin update linkedin-mcp-server@linkedin-mcp-server
```

### Update with Docker

```bash
docker pull stickerdaniel/linkedin-mcp-server:latest
```

Use the `4.32.0` tag instead of `latest` to pin this release.

---

**New contributors 🎉** @jagajaga, @arthur-c, @donejeh, @shixi-li, @CodeSmithCeo

**Full Changelog**: https://github.com/stickerdaniel/linkedin-mcp-server/compare/v4.31.0...v4.32.0
