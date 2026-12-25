# Getting started with Hatchlight

This guide is for people who want to make pictures and videos with
Hatchlight, with no experience of AI models needed. It covers the desktop app;
to run Hatchlight for a household or a team, see
[Self-hosting](self-hosting.md), and for the command line and AI agents, see
[Command line and agents](command-line.md).

- [Install](#install)
- [Your first picture](#your-first-picture)
- [Which model to start with](#which-model-to-start-with)
- [Cloud models, with your key](#cloud-models-with-your-key)
- [Chat and Advanced](#chat-and-advanced)
- [Which model you prefer](#which-model-you-prefer)
- [Keep a character the same](#keep-a-character-the-same)
- [Change a picture](#change-a-picture)
- [Follow a guide picture](#follow-a-guide-picture)
- [The gallery](#the-gallery)
- [Your own styles: LoRAs and models](#your-own-styles)
- [Coming from ComfyUI or another app](#coming-from-comfyui-or-another-app)
- [Characters and styles](#characters-and-styles)
- [When something goes wrong](#when-something-goes-wrong)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Words used here](#words-used-here)

## Install

Download the installer for your system from the
[latest release](https://github.com/hatchlight/hatchlight/releases/latest)
and run it. The app updates itself when a new version comes out.

The installers are not signed yet, so your system may warn you the first
time:

- **Windows:** if Windows says it protected your computer, choose **More
  info**, then **Run anyway**.
- **macOS:** if macOS says the app is damaged or cannot be opened, move it to
  Applications, run `xattr -cr /Applications/Hatchlight.app` in Terminal, and
  open it again.

Why they are not signed, and how signing will work: the
[code signing policy](../CODE_SIGNING_POLICY.md).

If you prefer the terminal, `hatchlight setup` goes through the same choices,
asking before each change: see
[Set up from the terminal](command-line.md#set-up-from-the-terminal). The
desktop app does not put a `hatchlight` command on your system; see
[Getting the command](command-line.md#getting-the-command).

Hatchlight needs no account. Check [Where it runs](../README.md#where-it-runs)
to see whether models can run on your computer; if they cannot, cloud models
still work.

## Your first picture

The first time you open Hatchlight, it shows **Choose a model and start
creating**:

1. At the top, choose **Image** or **Video**.
2. **Your computer** shows your graphics card and how much memory it has.
   Hatchlight uses it to tell which models will run well; there is nothing
   to do there.
3. The model marked **Recommended**, under **Best for you**, is a good first
   choice. Each model on your computer says how it runs here:
   - **Runs great here**: it fits in the graphics card's memory.
   - **May be slow**: it borrows the computer's own memory, which works but
     takes longer.

   Models too big for your computer are hidden at the end of the list.
   **See the difference before you choose** shows the same prompt drawn by
   each model.

4. Choose **Download and use**. The button shows the download's size. The
   model goes through **Downloading**, **Checking** and **Ready**. It is
   downloaded once, and then works offline.
5. In **Describe what you want to create**, write what you want to see, or
   pick one of the suggestions, and choose **Generate**.

The picture sharpens on screen while it forms. If you already know your way,
**Skip, I know my way around** goes straight to an empty session.

After that, Hatchlight offers a short **tour** that points at the parts of the
app one at a time. It has three chapters: **The basics**, **Styles, LoRA and
training** and **Cloud keys and server mode**. Open any of them again from
**Tutorial** at the bottom of the sidebar, or start over from
**Settings → General → Tutorial**. Use **←** and **→** to move between steps
and **Esc** to leave.

Models on your computer are free, and nothing you make leaves it. Cloud
models are paid per picture or video, to the service that runs them (see
[below](#cloud-models-with-your-key)).

## Which model to start with

Models need graphics card memory, sometimes called VRAM. Many come in
several versions: a larger one (16-bit) that looks best, and smaller ones
(8-bit and 4-bit) for cards with less memory. Hatchlight installs the best
version that fits your computer, so you do not need to choose. To pick
another one, open the model on the **Models** screen and choose **Install
this version**.

Good first models, with the graphics card memory each version needs to run
at full speed:

| Model                | Makes                                | Memory needed   |
| -------------------- | ------------------------------------ | --------------- |
| SDXL Turbo           | Pictures, in a second or two         | 8 GB            |
| Stable Diffusion 1.5 | Small pictures, on weak cards        | 4 to 5 GB       |
| Z-Image Turbo        | Pictures, good with text             | 6, 9 or 15 GB   |
| FLUX.1 schnell       | Pictures                             | 9 or 15 GB      |
| Stable Diffusion XL  | Pictures, slower and richer          | 9 GB            |
| Wan 2.1 1.3B         | Short videos, from words only        | 7 GB            |
| Wan 2.2 5B           | 720p videos, from words or a picture | 10, 12 or 17 GB |

On a card with less memory than that, a model may still run, more slowly.
On a computer with no graphics card Hatchlight can use, the first screen
suggests a cloud model instead.

The **Models** screen lists every model, with its size, what it is good
at, how it runs here (**Runs well here** or **Runs slowly: not enough
graphics memory**), and whether its license allows commercial use. Models
take 2 to 30 GB of disk each.

## Cloud models, with your key

Cloud models are the largest ones on the market: FLUX, GPT Image, Nano
Banana, Veo, Kling and more. They run on the service's computers, and you pay
the service for what you make, with your own account there.

To use one, you need an API key from the service: a long code that lets
Hatchlight use your account.

| Service    | Where to get a key                                                           |
| ---------- | ---------------------------------------------------------------------------- |
| fal        | [fal.ai/dashboard/keys](https://fal.ai/dashboard/keys)                       |
| OpenAI     | [platform.openai.com/api-keys](https://platform.openai.com/api-keys)         |
| Google     | [aistudio.google.com/apikey](https://aistudio.google.com/apikey)             |
| Replicate  | [replicate.com/account/api-tokens](https://replicate.com/account/api-tokens) |
| OpenRouter | [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys)           |
| ImagineArt | [platform.imagine.art/keys](https://platform.imagine.art/keys)               |
| MartLLM    | [martllm.com/dashboard/keys](https://martllm.com/signup?ref=agent:hatchlight&next=/dashboard/keys) |

fal and Replicate each give access to many picture and video models with one
key. OpenAI, Google and OpenRouter keys also run the assistant (see
[Chat](#chat-and-advanced)). Paste the key when Hatchlight asks for it
(**Paste your API key**, then **Save and continue**), or in **Settings >
Keys**. The key stays on your computer and is sent only to its service.

Each result shows what it cost, and the assistant asks before it uses a paid
model.

## Chat and Advanced

Everything you make belongs to a **session**. **New session** in the sidebar
starts one, and **Sessions** lists the earlier ones. Each session can be
worked in two ways, switched at the top:

- **Chat**: talk to the assistant as you would to a person. Ask for "a fox
  in the snow", then "make it bigger", "now in 16:9, with FLUX", or "try
  another model". It picks models, writes the prompts and makes the
  pictures. The assistant needs a key for OpenAI, Google or OpenRouter. In
  the Windows app it can also run on your computer, for free, once its
  language model is installed in **Settings**.
- **Advanced**: every setting within reach, with no assistant needed. The
  buttons under the prompt open them: the models, the **Format** (ratio,
  how many and how long), and **More** (references, guide, characters, styles and LoRAs).
  Choose one or more models and write a prompt: each makes its own take, side
  by side, with its time and cost. Click a picture to choose it; a panel opens
  with what to do next, and **Open large** shows it full size.

Both show the same session, so you can switch at any time.

You can write in your own language. Some models (SDXL, FLUX.1, Chroma) read
prompts well only in English. **Settings > Helpers** puts your
prompt into English for them, and you see what was sent: choose **Translate
with**, and install the translator if it asks. **Improve prompt** turns a
short idea into a detailed prompt. Both run on your computer on Windows (and
under WSL); elsewhere they need a cloud key.

## Which model you prefer

When you compare two models or more, mark the result you like best with
**This one** under it; press it again to clear it, or pick another. It works
in both views, with the mouse or the keyboard. Only comparisons between
models can be picked, since only they say which model you prefer.

**Models you prefer** in the sidebar ranks the models by your picks: how
many comparisons each won, and its median time and cost per picture on your
computer. Narrow it to pictures or videos, the last 30 days, or a kind of
prompt, such as portraits, text in the picture or editing. Times include
loading the model and waiting in line. A model with few
comparisons is marked and ranks lower until there are more, so one lucky win
does not top the list.

To choose without knowing which model made what, turn on **Settings >
General > Hide model names until I pick**: the results show as Model A,
Model B…, in an order of their own, until you pick. It cannot hide
everything: a local model's picture forms on screen as it is made, and the
models run in the order you chose them.

**Copy as Markdown** and **Download image** share the ranking with only the
model names, the numbers, your GPU and the date; tick **Include one example
per model** to add the pictures you picked. In the terminal,
`hatchlight rank` lets you pick blind between two models at a time,
`hatchlight ranking --kind portrait` prints the ranking, and agents can ask for
it with the `model_ranking` tool. When you name no model, the assistant,
agents, the terminal and other apps use your favourite once you have picked
enough. To choose one yourself, run `hatchlight prefer <model>`, for any prompt
or with `--kind` for one kind: it comes before the ranking.

## Keep a character the same

For a comic, a storyboard or a mascot, the same character must look the same
in every picture. Click the picture that shows it as it should look and choose
**This is the character**. Then click any other picture and choose **Compare
with the character**: you get a score from 0 to 100 and what differs, such as
"coat is blue, should be green". From 70 up the character holds. Without a
chosen character, the picture is compared with the reference images in the
composer.

The comparison uses Qwen2.5-VL, the model that describes pictures, when it is
installed from **Models**: free, and about a minute per comparison without a
graphics card. Otherwise it uses the assistant's cloud model, on your key.

In the Chat view, tell the assistant you are making a series with one
character: it checks each new picture against the first one and, when the
character drifted, tries again with the missing details or with the first
picture as a reference, at most twice, then tells you the score and what
still differs. In the terminal, `hatchlight check ast_… --like ast_…` does the
same, and agents have the `check_consistency` tool.

To keep a person in new scenes, give their picture as a reference to a model
that follows given pictures, such as FLUX.2 klein: the composer lists those
pictures under **Characters and pictures to follow**, and the prompt can say
"the person in picture 1, now on a beach". To use the same person again
later without finding the picture, save them as a
[character](#characters-and-styles).

## Change a picture

Any picture can be the start of the next one. Click it, then:

- **Use as reference**: the next prompt starts from this picture.
- **Upscale ×4**: makes the picture four times larger. It appears once the
  Real-ESRGAN model is installed from **Models**.
- **Talk about it**: ask the assistant about this picture.

Once a picture is the reference, the **Advanced** view shows it above the
prompt, under **Reference images**, with more tools:

- **Change** sets how much of the picture may change, from a little to
  almost everything.
- Click the small picture to crop it, turn it left or right, or flip it.
- **Mark area**: paint over the part to redraw, with the brush and the
  eraser, then **Use this area**. The rest stays as it is.
- **Make room**: give the picture a new shape or more space around it, and a
  model draws what is new.

**Mark area** and **Make room** need a single reference and a model that can
redraw part of a picture; they appear when one is chosen. **Add reference
image** adds a picture of your own.

To make a picture move, use it as the reference, switch to **Video**, and
describe how it should move: the picture becomes the video's first frame.
This needs a video model that starts from a picture, such as Wan 2.2 5B or a
cloud video model.

## Follow a guide picture

A guide picture gives a new picture its layout without its look: the
outlines of a drawing, the pose of a person, or the depth of a scene. In the
**Advanced** view, open **More** and choose **Add a guide picture** (or **Use the last
reference**), then under **What to follow** choose **Outlines**, **Pose** or
**Depth**, and how closely to **Follow** it.

It needs a model that follows a guide picture:

- **Z-Image Turbo, guided**, on your computer, from **Models**. It adds about
  2 GB to Z-Image Turbo, whose files it shares. It finds the outlines of any
  picture itself. For pose or depth, the guide must already be a map (a pose
  skeleton or a depth picture): switch on **This picture already is a map**.
- **Z-Image Turbo on fal**, in the cloud with your key, which also makes the
  pose or depth map from any photo.

The guide takes the model's nearest shape. In the terminal, `--guide` does the
same: see [Command line](command-line.md#make-pictures-from-the-terminal).

## The gallery

Every picture and video is saved on your computer, with the prompt and
settings that made it. **Gallery** shows them all, and **Search prompts**
finds them again. Deleting a session keeps its pictures in the gallery.

## Your own styles

A LoRA is a small file that teaches a model a style or a subject. On the
**Models** screen:

- **Add a LoRA**: add one you downloaded. LoRAs are made for one family of
  models. Stable Diffusion XL and 1.5 (and checkpoints of them), FLUX.1
  schnell, FLUX.2 klein 4B and Z-Image (Turbo too) take them.
- **Add a model**: add a whole Stable Diffusion XL or 1.5 model (a
  checkpoint), as a `.safetensors` file.
- **Models from other apps**: already have models in ComfyUI, AUTOMATIC1111,
  Forge, Forge Neo, SwarmUI or Stability Matrix? Add that app's folder (or its models folder),
  or pick it when Hatchlight finds it. Its checkpoints and LoRAs show up with
  yours and are used where they are: nothing is copied, moved or deleted.
  Only SDXL and SD 1.5 checkpoints, and LoRAs for a family Hatchlight runs,
  are used; other files are counted as skipped. Hatchlight looks again each
  time it starts, or when you choose **Look again**.
- **From Hugging Face**: `hatchlight install hf:owner/repo` in the terminal,
  or a `hatchlight://hf/owner/repo` link, opens a model from Hugging Face. A
  model the catalog has is installed as usual; a single SDXL or SD 1.5
  checkpoint or a LoRA is added after Hatchlight shows its size and license
  and you agree. Models made of many files are not supported yet.
- **Train a LoRA**: teach Stable Diffusion XL a subject or style from your
  own pictures. It needs Windows (or WSL), an NVIDIA card with 12 GB of
  memory, and Stable Diffusion XL installed. It downloads about 6 GB of tools
  the first time (**Install the trainer**). Then:
  1. Give it a **Name** and a **Trigger word**: a made-up word, such as
     `qzporcelain`, that stands for what it learns.
  2. Add 10 to 30 sharp pictures, **From this computer** or **From your
     pictures**, varied in angle and background.
  3. Describe each picture, or let Hatchlight do it with **Describe them**
     (it needs a model that looks at pictures, such as Qwen2.5-VL or Qwen3-VL,
     installed in **Settings**, under **Language models on this computer**).
  4. Confirm that you may use the pictures, and choose **Start training**.
     800 steps take about 10 minutes on a 12 GB card.
  5. **How it is learning** shows sample pictures along the way. If one
     already looks right, stop there and keep that step.

To use a LoRA, choose it under **More > Styles (LoRA)** in the **Advanced** view,
with a model of its family. Its trigger word is added to your prompt for
you.

## Coming from ComfyUI or another app

Hatchlight is its own app, not a ComfyUI node or workflow. It can still use
the models you already have in ComfyUI, AUTOMATIC1111, Forge, Forge Neo,
SwarmUI or Stability Matrix, where they are:

- In the app, open **Models > Models from other apps** and add that app's
  folder (or its models folder), or pick it when Hatchlight finds it.
- In a terminal, run `hatchlight folders add ~/ComfyUI` (with your own path).

Its SDXL and SD 1.5 checkpoints, and its LoRAs for a family Hatchlight runs,
then show up with yours. Nothing is copied, moved or deleted, and other files
are counted as skipped. Removing the folder later leaves its files where they
are. On a server in Docker, mount the folder into the container first: see
[Self-hosting](self-hosting.md#settings).

## Characters and styles

Make the same character, or keep the same style, without remembering the
LoRA, its trigger word, the pictures and the seed each time. In
**Characters and styles** (in the sidebar), save:

- a **character**: up to 4 pictures of them, LoRAs with their strength, the
  words that describe them, and a seed;
- a **style**: its words, LoRAs and example pictures, and a shape.

Each can also name the model to use when none is chosen. You can start one
from a picture: **Save as character** or **Save as style** in the gallery or
next to a result fills it in with that picture and what made it. After
training a LoRA, the same buttons make one from the new LoRA and its
trigger word.

Then use them by name:

- in the **Advanced** view, under **More > Character and style**;
- in the chat: "Rex on the beach, in my watercolor style". The assistant
  asks when a name could mean more than one;
- in the terminal: `hatchlight generate "Rex asleep" --character Rex
  --style Watercolor`;
- from other apps, in a prompt sent through the AUTOMATIC1111 or OpenAI
  image API: `a heron <style:Watercolor>`.

What a character or style adds depends on the model. A model that follows
given pictures (FLUX.2 klein, Qwen-Image-Edit, …) gets the character's
pictures first, and the prompt calls them "the person in picture 1". A
model that takes LoRAs gets the ones of its family, with their trigger
words. Its words are added to your prompt, and its seed and shape are used
when you set none. The picture remembers which character and style made it.

A picture kept by a character or style cannot be deleted from the gallery
until you take it out of them. When one of their LoRAs is removed,
Hatchlight says so instead of making the picture without it.

## When something goes wrong

**"… does not run on this computer".** The model, or the version you picked,
needs more memory than your computer has. Pick a model marked **Runs well
here**, a smaller version of it (**Install this version**), or a cloud model.

**Generating is very slow.** The model borrows the computer's memory (**Runs
slowly: not enough graphics memory**). Try a smaller model or version. If it
says **Waiting for another Hatchlight to free the graphics card**, other
pictures, another copy of Hatchlight, or a LoRA being trained are using the
card, and yours starts when it is free.

**Chat does not answer, or asks you to set up the assistant.** The assistant
needs a key for OpenAI, Google or OpenRouter, or, in the Windows app, its
language model in **Settings**. Without one, use **Advanced**.

**"… cannot use reference images".** That model makes pictures or videos
from words only. Choose another, such as one that edits pictures, or Wan 2.2
5B for video.

**"Could not download …" or the download was cut short.** The site that
hosts the model was busy or the connection dropped. Try again: the download
resumes where it stopped.

**"Not enough disk space".** Free some space, or move your models to another
disk: **Models > Folder for models > Change**.

**"The engine for … is not installed" or "The engine download is damaged".**
Install the model again from **Models**.

**"Add your … key in Settings to use this model".** That model runs in the
cloud: add a key for its service (see
[Cloud models](#cloud-models-with-your-key)).

**The picture does not follow the prompt.** Try another model: each one
draws in its own way, and some read prompts well only in English (see
**Settings > Helpers**, [above](#chat-and-advanced)). **Improve prompt** often
helps too.

**Where are my files?** See [Your data](../README.md#your-data).

Something else? Open an
[issue](https://github.com/hatchlight/hatchlight/issues/new/choose) and say
what you did, what happened, and your system and graphics card.

## Keyboard shortcuts

Hatchlight can be used with the keyboard. On macOS, **Cmd** works wherever
the table says **Ctrl**.

| Keys                                       | What it does                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| Tab                                        | The first thing Tab reaches is a "Skip to main content" link                       |
| Ctrl+B                                     | Show or hide the sidebar (not while typing in an input, textarea or editable text) |
| Enter, in the prompt                       | Send the prompt                                                                    |
| Shift+Enter, in the prompt                 | Start a new line (an input method composing a word keeps its Enter)                |
| Escape, on a wide window                   | Close the opened panel                                                             |
| ArrowRight / ArrowLeft, in the guided tour | Next step / previous step (not on the first step)                                  |
| Escape, in the guided tour                 | Stop the tour                                                                      |
| Arrow keys, on the crop area               | Move the crop                                                                      |
| Shift+Arrow keys, on the crop area         | Make the crop larger or smaller                                                    |
| Arrow keys, on the extend area             | Move the added picture                                                             |

## Words used here

- **Model**: the AI that makes the pictures. Each draws in its own way.
- **Local model**: runs on your computer, free and private, once downloaded.
- **Cloud model**: runs on a service's computers, paid with your key.
- **Graphics card memory (VRAM)**: the memory on your graphics card. It
  decides which models run fast. On a Mac with Apple Silicon, the computer's
  memory is shared with the graphics.
- **Version (16-bit, 8-bit, 4-bit)**: the same model made smaller to fit
  cards with less memory, at a small cost in quality.
- **Prompt**: the words that describe what you want.
- **Reference**: a picture the next one starts from.
- **Guide picture**: a picture whose outlines, pose or depth the next one
  follows, without its colours or details.
- **Mark area**: painting over the part of a picture to redraw (a mask).
- **LoRA**: a small add-on that teaches a model a style or a subject.
- **Checkpoint**: a whole model file, such as a community version of Stable
  Diffusion XL.
- **API key**: the code that lets Hatchlight use your account on a cloud
  service.
- **WSL**: Windows Subsystem for Linux, a way to run Linux inside Windows.
  Only needed if you run Hatchlight from source.
