#! /usr/bin/env node
/// <reference path="../runner/make-run-script-wrapper.global.d.ts" />

/* global makeRunScriptWrapper */

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const scriptName = process.env.npm_lifecycle_event
const scriptPayload = process.argv[3]

const pkgJsonPath = process.env.npm_package_json
const globalPrefix = process.env['npm_config_global_prefix']
// the bin dir of the npm running this script, e.g. <prefix>/lib/node_modules/npm/bin
const npmBinDir =
  process.env.npm_execpath && path.dirname(process.env.npm_execpath)

/**
 * Bin names pinned via node_modules/.bin_override - see
 * runner-bin-confusion.md. `global` is a path to link to, `local` is a direct
 * dependency whose bin to link to, skipped if not installed.
 *
 * @type {Record<string, { global?: string; local?: string }>}
 */
const binOpinions = {
  node: { global: process.execPath },
  npm: { global: npmBinDir && path.join(npmBinDir, 'npm-cli.js') },
  npx: { global: npmBinDir && path.join(npmBinDir, 'npx-cli.js') },
  // set by npm and pnpm to their bundled node-gyp, resolved by the package manager itself
  'node-gyp': { global: process.env.npm_config_node_gyp },
  tsc: { local: 'typescript' },
  lerna: { local: 'lerna' },
  parcel: { local: 'parcel' },
  webpack: { local: 'webpack' },
}

if (!pkgJsonPath) {
  throw Error(
    `[LavaMoat] FATAL: 'npm_package_json' environment variable is missing. A modern package manager is required.`
  )
}

if (!scriptName) {
  console.error(
    `[LavaMoat] Warning: 'npm_lifecycle_event' environment variable is missing.`
  )
}

const pkgJsonFolder = path.dirname(pkgJsonPath)

// There's no reasonable way to pass a node script as a shell in windows
// (along with other problems) and using WSL is probably a better approach for
// Windows users anyway.
const fallbackShell = '/bin/sh'
const shellArgs = ['-c']

const pathBinMatcherString = `node_modules${path.sep}.bin`

/** @type {(fragment: string) => boolean} */
let pathBinMatcher

if (globalPrefix) {
  // keep globally installed packages path in the same relative position with others in case
  pathBinMatcher = (fragment) =>
    fragment.endsWith(pathBinMatcherString) || fragment.startsWith(globalPrefix)
} else {
  pathBinMatcher = (fragment) => fragment.endsWith(pathBinMatcherString)
}

const wrapper = makeRunScriptWrapper(
  {
    scriptName,
    scriptPayload,
    projectRoot: pkgJsonFolder,
    pathBinMatcher: pathBinMatcher,
    customizePermissionsConfig: addMandatoryReads,
    readPackageJson: () => {
      try {
        return JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
      } catch {
        return undefined
      }
    },
    prepareBinOverrides,
  },
  {
    readFileSync: fs.readFileSync,
    existsSync: fs.existsSync,
    pathJoin: path.join,
    pathDelimiter: path.delimiter,
    tmpdir,
    realpathSync: fs.realpathSync,
    lstatSync: fs.lstatSync,
    readlinkSync: fs.readlinkSync,
  }
)

const customEnv = wrapper.processEnv(process.env)

// Note: spawnSync is used here instead of process.execve because execve is
// not available on Windows. Leaving this here to switch to execve in case other reasons to
// drop Windows support arise.
// process.execve(fallbackShell, [...shellArgs, scriptPayload], customEnv)

const result = spawnSync(fallbackShell, [...shellArgs, scriptPayload], {
  stdio: 'inherit',
  env: customEnv,
  cwd: pkgJsonFolder,
})
if (result.error) {
  console.error(
    `[LavaMoat wrapper failed to execute "${scriptName}"] ${result.error.message}`
  )
}
if (result && 'status' in result) {
  process.exit(result.status)
} else {
  process.exit(1)
}

/**
 * @param {Record<string, boolean | string | string[]>} configOptions
 * @param {NodeJS.ProcessEnv} _env
 */
function addMandatoryReads(configOptions, _env) {
  if (!configOptions['--permission']) {
    return
  }
  if (!configOptions['--allow-fs-read']) {
    configOptions['--allow-fs-read'] = []
  }
  if (Array.isArray(configOptions['--allow-fs-read'])) {
    configOptions['--allow-fs-read'].push(
      '$npm_config_prefix',
      '$npm_config_userconfig'
    )
  }
}

/** @type {NonNullable<MakeRunScriptWrapperOptions['prepareBinOverrides']>} */
function prepareBinOverrides({ dependencies, overrideDir }) {
  const nodeModules = path.dirname(overrideDir)
  // Populate a temp dir and rename it, so a concurrent run never sees a partial result.
  const tmpDir = fs.mkdtempSync(`${overrideDir}-`)
  try {
    for (const [binName, { global, local }] of Object.entries(binOpinions)) {
      const target = local
        ? dependencies.includes(local) &&
          localBin(path.join(nodeModules, local), binName)
        : global
      if (target && fs.existsSync(target)) {
        fs.symlinkSync(target, path.join(tmpDir, binName))
      }
    }
    fs.renameSync(tmpDir, overrideDir)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

/**
 * @param {string} pkgDir
 * @param {string} binName
 * @returns {string | undefined}
 */
function localBin(pkgDir, binName) {
  try {
    const { name, bin } = JSON.parse(
      fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')
    )
    const binPath =
      typeof bin === 'string' ? name === binName && bin : bin?.[binName]
    return binPath ? path.join(pkgDir, binPath) : undefined
  } catch {
    return undefined
  }
}

;;
/// <reference path="./make-run-script-wrapper.global.d.ts" />

/**
 * @param {MakeRunScriptWrapperOptions} param0
 * @param {MakeRunScriptWrapperIO} param1
 * @returns {MakeRunScriptWrapper}
 */
function makeRunScriptWrapper(
  {
    scriptName,
    scriptPayload: _scriptPayload, // might be useful to read in the future
    projectRoot,
    pathBinMatcher,
    customizePermissionsConfig,
    readPackageJson,
    prepareBinOverrides,
  },
  {
    readFileSync,
    existsSync,
    pathJoin,
    pathDelimiter,
    tmpdir,
    realpathSync,
    lstatSync,
    readlinkSync,
  }
) {
  const DEFAULT_PERMISSION_KEY = '#default'

  /** @param {string} filePath */
  function readJsonFile(filePath) {
    return JSON.parse(readFileSync(filePath, 'utf8'))
  }

  /**
   * Additively composes two configuration objects. Arrays are concatenated, and
   * nested objects are recursively merged.
   *
   * @param {any} parent
   * @param {any} config
   */
  function additiveCompose(parent, config) {
    const composed = { ...parent, ...config }
    for (const key of Object.keys(parent)) {
      if (key in config) {
        if (Array.isArray(parent[key]) || Array.isArray(config[key])) {
          composed[key] = [parent[key], config[key]].flat()
        } else if (typeof config[key] === 'object') {
          composed[key] = additiveCompose(parent[key], config[key])
        }
      }
    }
    return composed
  }

  /**
   * Reads and processes a config file
   *
   * @param {string} filePath - The path to the config file
   * @param {number} [depth] - The recursion depth for extend
   * @returns {Record<string, any>} - The processed configuration object
   */
  function readScriptConfig(filePath, depth = 0) {
    const conf = readJsonFile(filePath)
    if (typeof conf !== 'object' || conf === null || depth > 10) {
      throw Error(
        `Failed to load config.${depth > 10 ? ' (maximum extend depth exceeded)' : ''}`
      )
    }
    const { extends: parentPath, ...config } = conf
    if (!parentPath) {
      return config
    }
    const parent = readScriptConfig(
      pathJoin(filePath, '..', parentPath),
      depth + 1
    )

    return additiveCompose(parent, config)
  }

  /**
   * @param {Record<string, string>} configs
   * @param {string} scriptName
   * @returns {string | undefined}
   */
  function prefixMatch(configs, scriptName) {
    const keys = Object.keys(configs)
    const matchingKeys = keys
      .filter((k) => k.endsWith('*'))
      .filter((k) => scriptName.startsWith(k.slice(0, -1)))

    if (matchingKeys.length === 0) {
      return undefined
    }
    // longest prefix match wins
    const bestMatch = matchingKeys.reduce((a, b) =>
      a.length > b.length ? a : b
    )
    return configs[bestMatch]
  }

  /**
   * @param {object} opts
   * @param {Record<string, string> | undefined} opts.scriptsConfig
   * @param {string} [opts.scriptName]
   * @param {string} opts.projectRoot
   * @returns {{ config: Record<string, any>; name?: string }}
   */
  function readConfig({
    scriptsConfig,
    scriptName = DEFAULT_PERMISSION_KEY,
    projectRoot,
  }) {
    if (!scriptsConfig) {
      return { config: {} }
    }
    const configName =
      scriptsConfig[scriptName] ||
      prefixMatch(scriptsConfig, scriptName) ||
      scriptsConfig[DEFAULT_PERMISSION_KEY]

    // config needs to be optional, because it's opt-in first and specifying a default turns it opt-out.
    if (!configName) {
      return { config: {} }
    }
    const configPath = pathJoin(projectRoot, configName)
    let conf
    try {
      conf = readScriptConfig(configPath)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw Error(
        `[LavaMoat] Error loading script config file "${configPath}": ${message}`,
        { cause: err }
      )
    }
    return {
      config: conf,
      name: configName,
    }
  }

  /**
   * Adds features we'd want in Node.js permissions model and intend to
   * eventually upstream
   *
   * @param {ConfigOptions} configOptions
   * @param {NodeJS.ProcessEnv} env
   * @returns {void}
   */
  function permissionsModelCompatibilityExtensions(configOptions, env) {
    // 1. support env variables as values in allow-fs-*
    /**
     * @param {string} value
     * @returns {string}
     */
    const replaceEnvVar = (value) => {
      const envVarMatch = value.match(/^\$([A-Z_][A-Z0-9_]*)$/i)
      if (envVarMatch) {
        const envVarName = envVarMatch[1]
        if (env[envVarName] !== undefined) {
          return env[envVarName]
        } else {
          console.error(
            `[LavaMoat] Environment variable "${envVarName}" referenced in config but not found in environment`
          )
        }
      }
      return value
    }

    for (const key of ['--allow-fs-read', '--allow-fs-write']) {
      if (Array.isArray(configOptions[key])) {
        configOptions[key] = configOptions[key].map(replaceEnvVar)
      }
    }

    // 2. tmp write - crossplatform
    if (configOptions['--allow-fs-tmp'] === true) {
      delete configOptions['--allow-fs-tmp']
      const tmp = tmpdir()
      let tmpRealPath = tmp
      try {
        tmpRealPath = realpathSync(tmp)
      } catch {
        // if realpathSync fails, it's been restricted by permissions
        try {
          const stats = lstatSync(tmp)
          if (stats.isSymbolicLink()) {
            tmpRealPath = readlinkSync(tmp)
          }
        } catch {
          // silence the error and continue with no separate tmpRealPath
        }
      }
      // write doesn't grant read, sadly
      for (const perm of ['write', 'read']) {
        const allowOption = `--allow-fs-${perm}`
        if (configOptions[allowOption]) {
          if (configOptions[allowOption] === true) {
            continue // all of fs allowed, nothing to add
          }
          if (typeof configOptions[allowOption] === 'string') {
            // need to expand to multiple paths
            configOptions[allowOption] = [configOptions[allowOption]]
          }
          if (!Array.isArray(configOptions[allowOption])) {
            throw Error(
              `Unexpected type for ${allowOption}: ${typeof configOptions[allowOption]}`
            )
          }
        } else {
          // do this for both undefined and false
          configOptions[allowOption] = []
        }
        configOptions[allowOption].push(tmp)
        // because macos is being weird
        if (tmpRealPath !== tmp) {
          configOptions[allowOption].push(tmpRealPath)
        }
      }
    }
  }

  /** @param {ConfigOptions} configOptions */
  function makeFlagsFromConfig(configOptions) {
    return Object.entries(configOptions)
      .map(([arg, value]) => {
        if (typeof value === 'boolean') {
          return value ? arg : ''
        } else if (Array.isArray(value)) {
          return value.map((v) => `${arg}="${v}"`).join(' ')
        } else {
          return `${arg}="${value}"`
        }
      })
      .filter(Boolean)
      .join(' ')
  }

  /**
   * Checks the config obtained from package.json and puts it in as NODE_OPTIONS
   *
   * @param {ConfigOptions} configOptions
   * @param {NodeJS.ProcessEnv} env
   */
  function installNodeOptions(configOptions, env) {
    const existingOptions = env.NODE_OPTIONS
    const inLavaMoatEnvAlready = !!env.LAVAMOAT_RUN_CONF

    if (!configOptions) {
      return existingOptions || ''
    }
    // Calls to run can be nested, so existing NODE_OPTIONS are not to be preserved.
    // If end user needs to set some options, let them put those in the script config json too.
    // If this becomes an issue, we could use a separate env var to distinguish between options we set and options that were there already.

    // If we're not nested, but there are existing options, it's safe to warn the user without being annoying.
    if (
      !inLavaMoatEnvAlready &&
      existingOptions &&
      existingOptions.length > 0
    ) {
      console.error(
        `[LavaMoat] Warning: Replacing existing NODE_OPTIONS. Move them to the relevant JSON file in lavamoat/ if they were intentional.`
      )
    }

    customizePermissionsConfig(configOptions, env)

    permissionsModelCompatibilityExtensions(configOptions, env)

    const confOption = makeFlagsFromConfig(configOptions)

    return confOption.trim()
  }

  /**
   * Filter environment variables based on ban keywords
   *
   * @param {NodeJS.ProcessEnv} env
   * @param {string} lavamoatDir
   * @returns {NodeJS.ProcessEnv}
   */
  function filterEnv(env, lavamoatDir) {
    const banFilePath = pathJoin(lavamoatDir, '.env.ban.json')
    let banConfig

    try {
      banConfig = readJsonFile(banFilePath)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(
        `[LavaMoat] Warning: Failed to read .env.ban.json: ${message}.`
      )
      return env
    }
    let banKeywords = []
    try {
      if (Array.isArray(banConfig)) {
        banKeywords.push(...banConfig)
      } else {
        throw Error(`Expected .env.ban.json to contain an array of keywords`)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(
        `[LavaMoat] Warning: Failed to read .env.ban.json: ${message}.`
      )
      return env
    }

    /** @type {NodeJS.ProcessEnv} */
    const filteredEnv = {}
    const bannedEnv = []
    banKeywords = banKeywords.map((keyword) => keyword.toLowerCase())
    for (const [key, value] of Object.entries(env)) {
      if (
        !key.toLowerCase().startsWith('npm_config') &&
        banKeywords.some((keyword) => key.toLowerCase().includes(keyword))
      ) {
        bannedEnv.push(key)
      } else {
        filteredEnv[key] = value
      }
    }
    if (bannedEnv.length > 0) {
      console.error(
        `[LavaMoat] Warning: The following environment variables were banned: ${bannedEnv.join(', ')}`
      )
    }
    return filteredEnv
  }

  /** @param {string} PATH */
  function envPathOpinions(PATH) {
    const pathFragments = PATH.split(pathDelimiter)
    // This is to eliminate bin confusion attacks.
    // Find node_modules/.bin and remove it, put it on the end that gets looked up last when looking for a name in the path.

    /** @type {string[]} */
    const filteredFragments = []
    /** @type {string[]} */
    const nodeModulesBinFragments = []

    for (const fragment of pathFragments) {
      if (pathBinMatcher(fragment)) {
        nodeModulesBinFragments.push(fragment)
      } else {
        filteredFragments.push(fragment)
      }
    }
    // This should preserve order of items.
    const uniqueNodeModulesBinFragments = Array.from(
      new Set(nodeModulesBinFragments)
    )

    // Why would there even be multiple bin fragments? ecause
    // npm happily adds entries for hypothetical node_modules/.bin
    // in all parent dirs
    filteredFragments.push(...uniqueNodeModulesBinFragments)

    return filteredFragments.join(pathDelimiter)
  }

  /**
   * Lets the package manager adapter create `node_modules/.bin_override` with
   * links that pin known bin names. Returns the dir if it should go first in
   * PATH.
   *
   * @param {Record<string, any>} pkgJson
   * @returns {string | undefined}
   */
  function binOverrides(pkgJson) {
    if (!prepareBinOverrides) {
      return
    }
    const nodeModules = pathJoin(projectRoot, 'node_modules')
    const overrideDir = pathJoin(nodeModules, '.bin_override')
    // Skip if already created (a clean install removes it) or if running
    // under permissions - a nested run where fs access to even check
    // might be limited.
    if (
      !process.permission &&
      !existsSync(overrideDir) &&
      existsSync(nodeModules)
    ) {
      try {
        prepareBinOverrides({
          dependencies: Object.keys({
            ...pkgJson.dependencies,
            ...pkgJson.devDependencies,
          }),
          overrideDir,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(
          `[LavaMoat] Warning: Failed to create ${overrideDir}: ${message}`
        )
      }
    }
    return existsSync(overrideDir) ? overrideDir : undefined
  }

  return {
    processEnv: (existingEnv) => {
      const pkgJson = readPackageJson(projectRoot) || {}
      const { config, name: configName } = readConfig({
        scriptsConfig: pkgJson.scriptsConfig,
        scriptName,
        projectRoot,
      })

      // Smell: Windows environment variables are case-insensitive, but Node's process.env
      // might expose it as 'Path' instead of 'PATH'. Checking both ensures it doesn't get wiped out.

      const existingPath = existingEnv.PATH || existingEnv.Path || ''
      const overrideDir = binOverrides(pkgJson)
      let PATH = envPathOpinions(existingPath)
      // nested runs already have overrideDir in PATH
      if (
        overrideDir &&
        !`${pathDelimiter}${PATH}${pathDelimiter}`.includes(
          `${pathDelimiter}${overrideDir}${pathDelimiter}`
        )
      ) {
        PATH = `${overrideDir}${pathDelimiter}${PATH}`
      }

      const lavamoatDir = pathJoin(projectRoot, 'lavamoat')

      const fixedEnv = {
        ...filterEnv(existingEnv, lavamoatDir),
        LAVAMOAT_RUN_CONF: configName,
        PATH,
        NODE_OPTIONS: installNodeOptions(config.nodeOptions, existingEnv),
      }
      return fixedEnv
    },
  }
}


