# `oof`

A command to fix your mistake. 

## Install

```bash
npm i -g oof-i-made-a-typo
echo 'eval "$(oof-i-made-a-typo)"' >> ~/.bashrc
```

## Usage

Run `oof` instead of fixing your typos and your local LLM will do it for you.

```
$ gti checkout master
Command 'gti' not found, did you mean:
$ oof
1. git checkout master
2. git checkout main
3. git checkout master --
4. git checkout branch-name
5. git checkout master
[default:1] #? 

Switched to branch 'master'
Your branch is up to date with 'origin/master'.

```

## How does it work?

`oof-i-made-a-typo` prints a small bash function called `oof`. When you run `oof`, it passes your previous command
(`fc`) and its exit code to a local model (URL, model and prompt configured in `~/.oof`) and gets proposed fixes.
Shows them in a numbered list and prompts you to choose a number. The chosen command is run by your shell
(so `cd` and friends work) and added to history.

The failed command is never re-run.

## Config

`~/.oof` is JSON. It's created with these generic defaults the first time you run `oof`, so edit it to match your setup:

```json
{
  "url": "http://localhost:11434/v1/chat/completions",
  "model": "llama3.2",
  "key": "",
  "prompt": "The user ran a shell command that failed, probably because of a typo or a wrong flag. Reply with ONLY a JSON array of up to 5 corrected shell commands (strings), most likely first."
}
```

Any OpenAI-compatible endpoint works (Lemonade, Ollama, llama.cpp, LM Studio). `model` is required by some servers; switch per call with `OOF_MODEL=Phi-4-mini-instruct-GGUF oof` while you're testing which one you want. If you change `prompt`, keep the "JSON array of strings" reply format so i can be parsed.

At the time of writing, I'm getting decent and fast results from `Phi-4-mini-instruct-GGUF` from unsloth

## Inspiration

I wanted a simpler version of https://github.com/nvbn/thefuck
