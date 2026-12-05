# FriPeri Designer — Universal Agent Skill

One model-independent Agent Skills package for FriPeri CMS.

The canonical source is [SKILL.md](SKILL.md). Its name is `friperi-designer`. The package contains no credentials, executable dependencies or platform-specific permissions. It follows the [Agent Skills specification](https://agentskills.io/specification).

## Install

| Host | Installation |
| --- | --- |
| ChatGPT | Open Skills in the available Plugins/Skills interface, upload the ZIP or create a skill using the canonical instructions. Enable the skill if needed. |
| Claude | In supported Claude clients, upload the ZIP in Customize → Skills. Claude Code users can copy the directory to the supported skills location. |
| Gemini CLI | Extract the ZIP, then run `gemini skills install /absolute/path/to/friperi-designer`. This does not imply native skill import in the consumer Gemini web app. |
| Hermes Agent | Run `hermes skills install https://raw.githubusercontent.com/tanerim/FriPeri/main/skills/friperi-designer/SKILL.md` (direct URL installation; inspect the package before approving). Alternatively copy the extracted directory into your configured skill directory. |
| Codex / other Agent Skills hosts | Copy the extracted skill directory to the host's documented skills location, or use its supported installer. |
| Hosts without Agent Skills support | Supply the contents of SKILL.md as task instructions, if the host allows custom instructions. |

Installation controls, supported plans, invocation syntax and permissions vary by host. Use the skill by name in natural language, or the host's native skill invocation. Do not assume @friperi-designer works everywhere.

Official references:
- https://help.openai.com/en/articles/20001066-skills-in-chatgpt
- https://support.claude.com/en/articles/12512198-how-to-create-custom-skills
- https://geminicli.com/docs/cli/skills/
- https://hermes-agent.nousresearch.com/docs/guides/work-with-skills
- https://agentskills.io/specification

## Connect

The skill teaches the agent how to operate FriPeri; it does not grant network access or install tools. The host needs authenticated HTTPS execution or an explicitly configured MCP connection. Each deployment uses its own HTTPS origin and short-lived scoped token. Never include a token in the distribution package. Publication requires both explicit user authorization and content:publish scope.

Use REST directly or the matching FriPeri SDK / stdio MCP bridge from the repository. The current MCP server is local stdio, not remote HTTP. Hosts requiring a remote MCP connector need a separate transport implementation; installing this skill does not provide one.

## Example

> Use friperi-designer. Connect to my authorized FriPeri site using the configured credential. Create a modern English landing page introducing my research project, with responsive native sections and clear calls to action. Save it as a draft and report the result.

## Distribution

A FriPeri administrator can download the same canonical skill package from Configuration → AI Agents. The ZIP contains one top-level friperi-designer directory. To create a local distributable from a repository checkout:

```bash
cd skills
python -m zipfile -c friperi-designer.zip friperi-designer/
```

This is the initial portable release. Compatibility with every host/version has not been integration-tested; verify credential transport and a read-only context request before permitting writes. No external marketplace listing is implied.
