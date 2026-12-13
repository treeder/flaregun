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
    console.log(command ? `Unknown command: ${command}` : 'No command specified. Available commands: setup')
    process.exitCode = 1
}
