# From Bug Jar to your tracker

**Copy site** is enough for a chat or an e-mail, and **GitHub** on a finding opens an issue without any of this. This page is for sending the downloaded `.org` file on to a tracker, a ticket or a script.

The programs are in [`tools/`](../tools). They need [Node.js](https://nodejs.org) 20 or later. Run them from the root of this repository, and write the name of your own file in place of `report.org`.

Read the report through before you send it. It can hold page addresses and text from the page.

## A tracker that imports CSV, such as Jira

```sh
node tools/bug-jar-convert.mjs report.org -f csv > bugs.csv
```

On Windows, run this in Command Prompt or in PowerShell 7.4 or later.

In the tracker's import, use the **Summary** column as the title and the **Description** column as the description. Description is the note you wrote. **Covered by**, **DOM path**, **URL** and **Browser** have columns of their own.

## GitHub issues

```sh
node tools/bug-jar-to-github.mjs report.org --repo owner/name
```

It shows one issue at a time and waits for your yes. You also need [GitHub's own program, `gh`](https://cli.github.com), signed in.

Run it once for each file. It doesn't look for issues you have opened before, so a second run can open the same ones again.

## A ticket or pull request that already exists

```sh
node tools/bug-jar-convert.mjs report.org -f md
```

Paste the result.

## Your own script

```sh
node tools/bug-jar-convert.mjs report.org -f json
```

## Only some of the findings

Add either of these to a `bug-jar-convert.mjs` command:

| Add | You get |
| --- | --- |
| `--host example.org` | Findings from that site and its subdomains |
| `--state TODO` | Findings that aren't marked as done. Each heading in the file begins with its state |

## An AI assistant

Give it the file and [AGENTS.md](AGENTS.md). Its tool makes a preview of each issue for you to approve, and checks whether the finding is in the repository already.
