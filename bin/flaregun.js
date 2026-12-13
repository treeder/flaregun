#!/usr/bin/env node

import { setup } from './setup.js'

const pargs = process.argv
const command = pargs[2]
const args = pargs.slice(3)

switch (command) {
  case 'setup':
    await setup(args)
    break
  default:
    console.error(
      command
        ? `Unknown command: ${command}. Available commands: setup`
        : 'No command specified. Available commands: setup',
    )
    process.exitCode = 1
}
