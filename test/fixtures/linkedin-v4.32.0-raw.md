### Highlights

- **Easy Apply end to end.** `submit_easy_apply` fills and sends a form when confirmed. ([#1427](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1427))
- **Sign in from the chat.** Docker users log in to LinkedIn inside Claude Desktop. ([#1534](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1534))
- **Busy servers stay up.** A fresh tab after each call keeps renderer memory flat. ([#1583](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1583))

### Features

- New `submit_easy_apply` tool answers an Easy Apply form and sends it when confirmed. ([#1427](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1427))
- Add optional chronological and relevance sorting to post searches. ([#1507](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1507))
- `search_jobs` takes `start` to continue a search from where an earlier call stopped. ([#1521](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1521))
- get_inbox, get_conversation and search_conversations name the zone of message times. ([#1524](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1524))
- get_feed takes max_scrolls to cap how far it scrolls the feed. ([#1530](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1530))
- Docker users sign in to LinkedIn in the chat, in Claude Desktop and other MCP App hosts. ([#1534](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1534))
- Several clients can open a LinkedIn login at once, and the first sign-in is used by all. ([#1537](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1537))
- The Easy Apply form tools now read and answer the dialog that a button opens. ([#1577](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1577))
- New `save_job` tool saves a job posting to your saved jobs. ([#1580](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1580))

### Bug Fixes

- Cookie export and import skip non-LinkedIn domains and refuse a session without li_at. ([#599](https://github.com/stickerdaniel/linkedin-mcp-server/pull/599))
- Write local notes and state files as UTF-8 instead of the locale code page. ([#1511](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1511))
- search_jobs with easy_apply asks for Easy Apply jobs, not jobs with under 10 applicants. ([#1523](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1523))
- --import-from-browser opera finds Opera One profiles, which live under Default/. ([#1525](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1525))
- search_conversations waits for its results instead of returning LinkedIn's empty state. ([#1526](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1526))
- A bare company slug shaped like a LinkedIn host, such as `linkedin.com`, is accepted. ([#1544](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1544))
- One malformed link no longer fails a whole section read or a job apply lookup. ([#1545](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1545))
- A mount point holding a carriage return no longer hides where the profile is stored. ([#1546](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1546))
- Installer output now redacts a download URL glued to other text. ([#1547](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1547))
- Conversation tools refuse an encoded short link as thread_id before opening a browser. ([#1552](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1552))
- get_person_profile returns every skill instead of only the first ten or so. ([#1562](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1562))
- get_person_profile waits for the main page's About, Activity and other cards to load. ([#1569](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1569))
- The --log-level and --transport options accept any case, as LOG_LEVEL and TRANSPORT do. ([#1570](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1570))
- search_conversations refuses blank keywords before opening the browser. ([#1576](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1576))
- get_company_posts and the profile posts sections return captured post permalinks. ([#1579](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1579))
- Renew tabs between calls to limit memory growth, except in macOS windowless mode. ([#1583](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1583))
- A cancel during cleanup of a failed browser start ends as a cancel, not NetworkError. ([#1585](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1585))
- send_message finds the profile's Message button when its top card holds a nested section. ([#1586](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1586))
- A slow feed at startup no longer discards a working session and asks for a new login. ([#1587](https://github.com/stickerdaniel/linkedin-mcp-server/pull/1587))
