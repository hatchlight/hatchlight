# Command line and agents

Hatchlight's program makes pictures from the terminal, and lets AI agents
make them with your models. To use the app itself, see
[Getting started](getting-started.md); for apps that speak OpenAI's or
AUTOMATIC1111's image API, see [Use it from other apps](other-apps.md).

- [Getting the command](#getting-the-command)
- [Make pictures from the terminal](#make-pictures-from-the-terminal)
- [Set up from the terminal](#set-up-from-the-terminal)
- [Use a server with accounts](#use-a-server-with-accounts)
- [Use it from an AI agent](#use-it-from-an-ai-agent)

## Getting the command

The examples below are written as `hatchlight <command>`. Run them in one of
these ways:

- **From a source checkout** (see [Install](../README.md#install)): from the
  Hatchlight folder, `bun run start <command>`.
- **Without a checkout:** install [Bun](https://bun.sh) 1.4 or newer, then
  `bunx hatchlight <command>`, which runs the
  [npm package](https://www.npmjs.com/package/hatchlight).

The desktop app does not put a `hatchlight` command on your system. To
connect an agent to the desktop app, use **Settings > AI agents** in
the app: see [below](#use-it-from-an-ai-agent).

From a checkout or with the npm package, run it only from folders you trust;
for an agent, that is the folder it works in. Bun reads the folder's
`bunfig.toml`, `tsconfig.json` and `.env` before Hatchlight starts, and `bunx`
prefers a `hatchlight` in its `node_modules`: Hatchlight cannot prevent those
from running code. The programs we compile, in the desktop app and the Docker
image, do not read these files.

Every command has `--help`, and `hatchlight --help` lists them all.

## Make pictures from the terminal

```sh
hatchlight models                         # what can be used now
hatchlight generate "a lighthouse at dusk" -m local/sdxl-turbo -o out/
hatchlight generate "the same, at night" -r out/first.png --seed 7
hatchlight generate "a dancer on a rooftop" -m local/z-image-turbo-guided \
  --guide pose.png --guide-kind pose --guide-map   # follow a ready pose map
hatchlight upscale ast_… -o big.png
hatchlight gallery lighthouse             # find what was made before
hatchlight get ast_… -o lighthouse.png
hatchlight ranking --kind portrait       # the models you picked most
hatchlight rank --rounds 5               # compare models blind, two at a time
hatchlight prefer z-image-turbo --kind portrait   # use it when none is named
hatchlight check ast_… --like ast_…      # the same character as the first picture?
hatchlight library add character Rex -r rex.png --lora rexy:0.8
hatchlight generate "Rex on the beach" --character Rex --style Watercolor
hatchlight library                        # your characters and styles
hatchlight library remove Rex
hatchlight generate --batch prompts.txt -o out/   # one prompt per line
hatchlight chat "a poster of a lighthouse, then make it warmer"
```

`generate` waits and shows how each model is doing. With the app open,
Ctrl+C stops waiting while the job goes on, to follow with
`status <session>`. Compare models by repeating `-m`. Every command takes
`--json` for scripts. Like agents, it uses the Hatchlight already running or
starts one for the command, and only models on your computer unless you pass
`--allow-paid`.

`--guide` takes a picture (an id or a file) whose outlines, pose or depth to
follow, with a model that follows a guide picture; `--guide-kind` is
`outlines` (the default), `pose` or `depth`, `--guide-map` says the picture
already is the map, and `--guide-strength` (0 to 1) how closely to follow it.
See [Follow a guide picture](getting-started.md#follow-a-guide-picture).
`--character` and `--style` use what you saved in
[Characters and styles](getting-started.md#characters-and-styles).

Without `-m`, `generate` uses the first of these that is installed and fits
the job:

1. the model the character or style prefers;
2. the model you set with `hatchlight prefer` for a kind the prompt is of
   (`portrait`, `landscape`, `text`, `product`, `illustration`, `photo` or
   `editing`, told by its words and the pictures given), then for any prompt;
3. the model you picked most in comparisons, in the app or with
   `hatchlight rank`, once there are enough;
4. the best free model.

With a character, the model you set with `hatchlight prefer` is used if it can
use the character, by its pictures or its LoRAs. If not, 3 and 4 choose among
the models that follow its pictures; without any, among those that can use it
otherwise, such as by its LoRAs. When no model can, the character is refused.

With `--batch`, each prompt gets its own. `hatchlight prefer` lists what you
set and `--clear` clears it, all or one `--kind`. Only models on your computer
can be preferred, so a preference never spends. Agents, the assistant and
[other apps](other-apps.md#models) follow it too.

### Compare models blind

`hatchlight rank` has two models make the same prompt and shows you their
pictures as A and B. Answer `a` or `b` for the better one, `s` to skip or `q`
(or Ctrl+D) to quit. Only after your vote does it say which model made which,
with its time and cost. It needs a terminal and two models that make pictures.

- `--rounds` is how many pairs to compare (5). Models that were never compared,
  even through others, meet first, then those with the fewest comparisons. A
  model that fails comes after those that have not, and one that fails twice
  is left out of the rest of the run. A round that fails does not count, and
  another is tried, up to twice as many rounds in all.
- `--kind` keeps to one kind of prompt: `portrait`, `landscape`, `text`,
  `product`, `illustration` or `photo`. Compare editing in the app: it needs a
  picture to start from.
- `--prompt` compares on your own prompt, and `-m a,b` only those models.
- Only models on your computer take part, unless you pass
  `--allow-paid --max-spend <usd>`. It then asks first, with the most the
  rounds may cost, with those tried again, and starts no round that could pass
  that. Once money runs short, cheaper pairs and those on your computer are
  favored. A paid picture
  that fails counts as if it had been charged. Paid models that do not say
  their price are left out.

Both pictures are opened as A and B, as copies in a temporary folder that is
removed at the end, and their paths are always printed, in case nothing opens
them. Duels are shown at the common size: the larger picture is scaled down,
and cut at its edges when their shapes differ, and neither is ever scaled up.
In Hatchlight they stay as they were made, in a session called "Model ranking".
Opening that session in the app before you vote can show which model made
which.

A model that fails, or whose picture cannot be read, gives no vote. What you
type before a question is asked does not answer it. Ctrl+C, or closing the
terminal, stops what is being made and ends. If that takes over 10 seconds, or
you press Ctrl+C again, it ends all the same, and what could not be stopped may
go on in a Hatchlight that was already running. With `--json`, only the final
ranking goes to standard output.

Your votes count in `hatchlight ranking`, like picks in the app. When a model
on your computer clearly wins, `rank` offers to set it with `hatchlight prefer`.

### Follow what is being made

`status`, `cancel` and `retry` follow, stop and redo a job, and `open` opens
the app, or a session in it.

## Set up from the terminal

```sh
hatchlight setup                  # from just installed to a first picture
hatchlight doctor                 # the GPU, disk, models and what is missing
hatchlight catalog                # models to download, and how they fit
hatchlight install sdxl-turbo     # download one and wait until it is ready
hatchlight install hf:owner/repo  # a model, checkpoint or LoRA from Hugging Face
hatchlight keys set fal           # asks for the key without showing it
hatchlight uninstall sdxl-turbo   # delete a model from this computer
hatchlight loras add style.safetensors
hatchlight folders add ~/ComfyUI  # use the models of another app where they are
hatchlight trainer install        # then train a LoRA from your pictures:
hatchlight train photos/ --name "My dog" --trigger qzxdog --consent --samples out/
```

### Step by step

`hatchlight setup` goes through what a new installation needs, one question at
a time. Each step looks at what is there first, and says **already done** when
it is, so it can be run again at any time:

1. **computer**: the graphics card, memory and disk, and what may be a problem.
2. **models**: the folders of other apps found here, or one you type, whose
   models are used where they are; then, when no model is ready, the one that
   runs best here, with its size, license and the room on the disk. Type
   another id from `hatchlight catalog` to see that one instead.
3. **keys**: keys for cloud models, typed without being shown.
4. **agents**: Claude Desktop, Claude Code, Cursor and Codex are connected one
   by one, only where they say they are not connected and no server named
   `hatchlight` is there. Otherwise, and always for VS Code, what to run or
   paste is shown and nothing is changed. Paid models stay off; once you have
   a key, you can turn them on for an agent you connect here, with a limit.
5. **test**: a first picture, made for free on this computer. With two models
   or more it also offers to [compare them blind](#compare-models-blind).

Enter at any question changes nothing, and what was typed before a question
does not answer it. A key held down ends it. Comparing asks as
`hatchlight rank` does. `q` or Ctrl+D goes straight to the summary, and so does
Ctrl+C, which exits with 130. A step that fails does not stop the next; the
summary says what was done, skipped or failed, and the command to go on with.
Ctrl+C during a download keeps what was downloaded: it stops a download of a
Hatchlight started for the command, and one that was already running goes on
with it.

```sh
hatchlight setup --only models,agents    # only these steps
hatchlight setup --yes                   # link the folders found, nothing else
hatchlight setup --install sdxl-turbo --connect cursor,codex --json
```

`--yes` downloads, connects and spends nothing. What `--install` and
`--connect` ask for is done before any question; an agent connected by `--connect` never gets paid models, and one
that cannot be connected safely is left as it is and counts as failed. With
`--json`, only the summary goes to standard output. Without a terminal and
without `--yes`, `--install` or `--connect`, what is missing is listed, nothing
is changed, and the exit code is 2. It exits with 1 when something failed. On a
server with accounts or a public demo it says why it does not apply.

### Models, keys and folders

`install hf:<owner>/<repo>` opens a Hugging Face repository: a model the
catalog has is installed as usual, and a single SDXL or SD 1.5 checkpoint or
a LoRA in a `.safetensors` file is added after it shows the file's size and
license and you agree (`--yes` skips the question). Name the file when the
repository has several: `hf:<owner>/<repo>/<file>`. The file downloads in
Hatchlight itself while the command shows how far it is; Ctrl-C stops it and
keeps nothing. On a Hatchlight server, only an admin, signed in, can add
files from Hugging Face: an API token cannot.

`hatchlight completions zsh` (or `bash`, `fish`) prints tab completion for
your shell. To have it in every terminal:

```sh
# bash: add to ~/.bashrc
eval "$(hatchlight completions bash)"
# zsh: add to ~/.zshrc
source <(hatchlight completions zsh)
# fish
hatchlight completions fish > ~/.config/fish/completions/hatchlight.fish
```

Keys can also come from the environment: `FAL_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY`, `REPLICATE_API_TOKEN`, `OPENROUTER_API_KEY`,
`IMAGINE_API_KEY`, `MARTLLM_API_KEY`. Export them,
or save them in the app: the desktop app and the Docker image do not read a
`.env` in the folder they start from.

## Use a server with accounts

On a Hatchlight [server](self-hosting.md), commands act as you, with an API
token you make in its **Settings > AI agents**:

```sh
read -rs HATCHLIGHT_TOKEN && export HATCHLIGHT_TOKEN   # paste it: not shown
hatchlight generate "a lighthouse at dusk" -o out/ --url https://hatchlight.example.com
```

Without `--url`, a command uses the Hatchlight on this computer, whatever the
environment says: `HATCHLIGHT_URL` is for `hatchlight mcp` only. `--token` gives
the token too, but other users of your computer can see an option. Both the
address and the token are needed, also on the computer that runs the server.
Each command says on standard error which server it uses, and starts and stops
none. `--url` and `--data-dir` do not go together.

The token is sent only to a server that says it has accounts. Commands follow
no redirect, so give the server's final address. Plain `http://` is refused,
except to this computer or with `--insecure`: the network, and the proxy when
`HTTP_PROXY` names one, can then read the token.

Over https the server's certificate is always checked, in `hatchlight mcp` too,
whatever `NODE_TLS_REJECT_UNAUTHORIZED` says. For a server with a certificate
of your own, export `NODE_EXTRA_CA_CERTS` with the path of the certificate, or
of the authority that signed it.

| Command                                                   | On a server                        | Token permission          |
| --------------------------------------------------------- | ---------------------------------- | ------------------------- |
| `models`, `status`, `gallery`, `ranking`, `get`           | yes                                | see                       |
| `catalog`, `doctor`                                       | yes                                | see                       |
| `keys`, `prefer`, `folders`                               | to list only                       | see                       |
| `generate`, `upscale`, `check`, `cancel`, `retry`, `chat` | yes                                | see and make              |
| `rank`                                                    | yes, without the offer to `prefer` | see and make              |
| `library`                                                 | yes                                | see; to change it, make   |
| `loras`                                                   | to list and add                    | see; to add, train LoRAs  |
| `trainer`                                                 | how it stands, `stop` and `finish` | see; to end one, train    |
| `train`                                                   | yes                                | see, make and train LoRAs |
| `setup`, `install`, `uninstall`, `open`                   | no                                 |                           |
| `completions`                                             | uses no server                     |                           |

What a token cannot do is refused before anything is asked. `users`, `backup`
and `restore` always act on this computer's data directory.

Paid models also need the token's _paid models_ permission, besides
`--allow-paid`. `retry` needs `--allow-paid` on a server, where what is run
again may be paid for again. `check` and the assistant may use a cloud key of
yours or of the server's, as in the app. A public demo takes no commands.

## Use it from an AI agent

`hatchlight mcp` lets an agent that speaks the
[Model Context Protocol](https://modelcontextprotocol.io), such as Claude Code
or Claude Desktop, make pictures and videos with your models: list them,
generate and compare, redraw a picture, follow a guide picture, upscale it,
search and save from your gallery, use your saved characters and styles
(`list_library`), check that a character stays the same
(`check_consistency`), and read which models you prefer (`model_ranking`).

**With the desktop app:** **Settings > AI agents** connects Claude
Desktop, Claude Code, Cursor and Codex (restart them afterwards). Cursor's and
Claude Desktop's settings files are edited, with a copy from before the first
change kept beside them as `….before-hatchlight`. Claude Code and Codex are
asked through their own command, and only to add a server where none named
`hatchlight` is seen: one already there is yours to remove first, and the app
shows how. Claude Code is also asked to remove it when it is the app's own.
Where this cannot be done safely, and always for VS Code, the app shows what
to run or paste and changes nothing itself.

In Claude Code, Codex and Cursor, a server named `hatchlight` counts as the
app's own only in the exact forms the app and its help give. One started from
a source checkout in a folder with another name, for instance, does not; in
Cursor it is replaced only after asking.

In Claude Desktop the app also asks before it replaces a server that is not its
own, and never removes one. There, the forms earlier versions wrote count as its
own too, wherever they were installed, source checkouts in any folder included.
One that uses a Hatchlight server elsewhere (`--url`, `--token` or their
variables) does not: its token may be nowhere else. Nor does a program given
another name, unless it is the one running now or is told its `--resources` and
only options of Hatchlight's. Replacing keeps nothing of what was there. While an
entry under the app's old name uses a server elsewhere, connecting is refused.

Each agent has its own limits. Paid models stay off unless you tick **Also let
it use paid models, on your keys**, and **Spend at most** caps what it spends.

**From the terminal**, `hatchlight setup --only agents` does the same, but
changes nothing that is already there.

**Without the app**, with Bun:

```sh
claude mcp add hatchlight -- bunx hatchlight mcp
```

From a source checkout:

```sh
claude mcp add hatchlight -- bun "$PWD/packages/cli/src/index.ts" mcp
```

It uses the Hatchlight already running, or starts one that stops with the
agent. By default only models on your computer are used, so it costs nothing;
`--allow-paid --spend-limit 5` also lets it use your cloud keys, up to $5 per
connection. Agents cannot install models: you do, in the app or with
`hatchlight install`. See
`hatchlight mcp --help`.

On a Hatchlight server, agents connect with an API token instead, over HTTP
at `/mcp` or with `hatchlight mcp --url`: see
[Agents](self-hosting.md#agents) in the self-hosting guide.
