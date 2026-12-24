# Luminara MCP

A free connector on every plan, using MCP, the standard way AI apps call outside tools. It works with Claude, ChatGPT, Cursor, and Grok when that app can call an HTTP MCP server. Free allows 100 calls a day. The included tools are projects, context, and reports. Paid research needs Agency or your own search login. Live answers from specific AI products stay Not measured unless you are on Agency or you connect your own search login.

- Docs: https://www.luminarasuite.com/docs/mcp.html
- Endpoint: https://www.luminarasuite.com/api/mcp
- Free: 100 calls a day
- Starter: 300 calls a day
- Growth and Agency: no daily MCP cap
- The daily count is per account. A new token does not reset it.
- Paid research needs Agency or your own search login

## Connect

Add the endpoint and sign in with your Luminara account. Your app registers itself, you see who is asking on a Luminara consent page, and you press Allow. No API key is needed. Agents connected this way use the free tools only, and Settings lists every connection with a Disconnect button.

- Grok: grok.com/connectors, New Connector, Custom, paste the endpoint.
- Claude Code: `claude mcp add --transport http luminara https://luminarasuite.com/api/mcp`, then `/mcp` to sign in. Or install the plugin: `claude plugin marketplace add LuminaraDigital/Luminara-Search-Oracle-Agent`, then `claude plugin install luminara@luminara`.
- Claude, ChatGPT: add a custom connector with the endpoint.
- Antigravity: add `{ "mcpServers": { "luminara": { "serverUrl": "https://luminarasuite.com/api/mcp" } } }` to `mcp_config.json`, then Authenticate.
- Cursor: add `{ "mcpServers": { "luminara": { "url": "https://luminarasuite.com/api/mcp" } } }` to `.cursor/mcp.json`.

Send one tools/call per request. A JSON-RPC batch with more than one tools/call is refused.

## Agents

Three named agents answer in every host, from what Luminara has stored for a project. They are free, and they read only: none of them crawls, re-checks or changes anything.

- Luminara Auditor (`ask_auditor`): the findings on record, worst first, with the date of the last audit.
- Luminara Fixer (`ask_fixer`): the fix drafts stored for the site, and the open findings that have none.
- Luminara Coach (`ask_coach`): the decision set for this week, or a candidate when none is set.

Hosts that list MCP prompts show the same three as `auditor`, `fixer` and `coach`. Pass the same value as `projectId` or as `domain`. With nothing stored yet, each one points at `run_site_check`.

When an action needs your approval, the agent gives you a luminarasuite.com link. Sign in, read what it wants to do, and choose Approve once or Deny. The link works for 30 minutes.

## API

POST https://www.luminarasuite.com/api/mcp with JSON-RPC 2.0 and header `MCP-Protocol-Version: 2025-06-18` (also 2025-03-26 and 2024-11-05).

Sign in with OAuth, or send `Authorization: Bearer lm_live_...`. The protected-resource and authorization-server metadata both list scopes `mcp:free` and `mcp:research`. The Allow screen grants `mcp:free`. `mcp:research` is for an Agency authorization.

Methods: `initialize`, `tools/list`, `tools/call`, `prompts/list`, `prompts/get`, `ping`. Send one `tools/call` per request.

Daily cap: Free 100, Starter 300, Growth and Agency no daily cap. The count is per account. A new token does not reset it. When the cap is hit, `tools/call` returns JSON-RPC `-32000` with code `MCP_DAILY_LIMIT`, the reset time, and `X-RateLimit-Reset`.

There is no separate REST OpenAPI file. Agents use this JSON-RPC endpoint. `tools/list` returns every tool with its input schema.

### run_site_check

Pass `url` or `domain` (a public domain or http(s) URL). One of them is required.

It reads `/robots.txt`, `/llms.txt`, `/ai.txt` and the homepage. AI crawlers checked: GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot, PerplexityBot, Perplexity-User, Google-Extended, Applebot-Extended. Rows are Pass or Fail with evidence Measured, or Not measured. Evidence URLs point at the file or page that was read. What to fix next lists the failed checks. A RealEstateAgent, LocalBusiness, ProfessionalService, Corporation, Organization, or a type whose name ends in Organization counts as a business identity tag.

Localhost, private addresses, link-local addresses, and internal suffixes such as .local and .internal are refused before any fetch. The call does not change the site and does not save a report. It counts as one MCP call.

## Tools

- run_site_check (free, read): public site check described above
- whoami (free, read): account, plan, calls used today
- list_projects, get_project_context, list_reports, get_report, get_guide (free, read)
- ask_auditor, ask_fixer, ask_coach (free, read): stored records, project id or domain
- create_project, update_project_context, save_report (free, write)
- draft_fix (free, read): a draft you ship yourself
- research_keywords, get_domain_overview, get_serp_results, get_backlinks_overview, get_visibility_snapshot, get_pagespeed_summary (paid)
- browse_observe, browse_act, browse_goal, browse_close (browser, Growth or Agency)

`tools/list` is the full schema list. This list is the short name list.

## API key (scripts and servers)

For a script with no browser, send a Luminara API key instead:

```json
{
  "mcpServers": {
    "luminara": {
      "url": "https://www.luminarasuite.com/api/mcp",
      "headers": {
        "Authorization": "Bearer lm_live_YOUR_KEY"
      }
    }
  }
}
```
