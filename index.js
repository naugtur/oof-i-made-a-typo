#!/usr/bin/env node
// No args: print the `oof` shell function (put `eval "$(oof-i-made-a-typo)"` in .bashrc).
// --fix: called by that function; asks the model, prints the chosen command to stdout.
const fs = require('fs'), os = require('os'), path = require('path')
const readline = require('readline')

// $? and fc are only visible inside the shell, so the function passes them in via env.
// The chosen fix is eval'd by the shell itself, so `cd`, `export` etc. work.
const SHELL_FN = `oof() {
  local rc=$? cmd
  cmd=$(OOF_RC=$rc OOF_CMD=$(fc -ln -1 -1) oof-i-made-a-typo --fix) || return
  eval "$cmd"; history -s "$cmd"
}
`

const configPath = path.join(os.homedir(), '.oof')
const template = {
  url: 'http://localhost:11434/v1/chat/completions', // any OpenAI-compatible endpoint
  model: 'llama3.2', // override per call: OOF_MODEL=name oof
  key: '', // optional API key
  prompt: 'The user ran a shell command that failed, probably because of a typo or a wrong flag. ' +
    'Reply with ONLY a JSON array of up to 5 corrected shell commands (strings), most likely first.',
}

async function fix() {
  let cfg
  try { cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) }
  catch (e) {
    if (e.code !== 'ENOENT') throw e
    fs.writeFileSync(configPath, JSON.stringify(template, null, 2) + '\n')
    throw new Error(`no config found, so I created ${configPath}\nPlease edit it to point at your model, then run oof again.`)
  }

  const { OOF_CMD = '', OOF_RC = '' } = process.env

  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cfg.key && { authorization: 'Bearer ' + cfg.key }) },
    body: JSON.stringify({
      model: process.env.OOF_MODEL || cfg.model,
      messages: [
        { role: 'system', content: cfg.prompt },
        { role: 'user', content: `Command: ${OOF_CMD.trim()}\nExit code: ${OOF_RC}` },
      ],
    }),
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  const text = (await res.json()).choices[0].message.content
  const fixes = JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] ?? '[]')
  if (!fixes.length) throw new Error('no suggestions from model: ' + text)

  // stdout is captured by the shell function, so talk to the user on stderr
  fixes.forEach((f, i) => console.error(`${i + 1}. ${f}`))
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  const n = (await new Promise(r => rl.question('[default:1] #? ', r))).trim() || 1
  rl.close()
  if (!fixes[n - 1]) process.exit(1)
  console.log(fixes[n - 1])
}

if (process.argv[2] === '--fix') fix().catch(e => { console.error('oof:', e.message); process.exit(1) })
else process.stdout.write(SHELL_FN)
