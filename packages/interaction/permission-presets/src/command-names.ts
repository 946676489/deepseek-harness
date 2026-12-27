/**
 * Lexical extraction of the command names a script runs, ignoring arguments.
 *
 * The whitelist tier stores argument-less command names and matches them
 * against every command a call would run. This module is the single home of
 * that parsing: the permission service reads it for matching and recording,
 * and the tool layer reaches it through the service.
 *
 * Parsing is lexical (shell-quote tokenization): operator tokens end a
 * segment and the first word of each segment is its command head. Quoted and
 * escaped heads are unquoted by the tokenizer. Assignments (`VAR=value`) are
 * prefixes, wrapper commands (`sudo`, `env`, `command`, `nohup`, `time`) are
 * skipped with their flag values, and control words (`if`, `for`, `while`,
 * `do`, …) introduce compound structures whose own words are skipped so the
 * commands they contain match instead. A word the tokenizer reports as a glob
 * or comment never names a command.
 * @module dsh-permission-presets/command-names
 */
import { parse } from 'shell-quote'
import type { ParseEntry } from 'shell-quote'

/** Words that introduce a compound structure rather than run a command. */
const CONTROL_WORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done',
  'case', 'esac', 'function', 'select', '!', '{', '}', '[[', ']]',
])

/** Wrapper commands whose argument is the command that runs. */
const WRAPPER_WORDS = new Set(['sudo', 'env', 'command', 'nohup', 'time'])

/** Words that open a `for` loop; the variable and the value list are skipped. */
const FOR_WORDS = new Set(['for'])

/** Words that open a conditional head; its condition words are skipped. */
const CONDITION_OPENERS = new Set(['if', 'while', 'until', 'case'])

/** Words that close a conditional head back into command position. */
const CONDITION_CLOSERS = new Set(['do', 'then', 'elif', 'else'])

/** An unquoted `NAME=value` assignment prefix. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u

/** How far the scan skips words inside one segment. */
type SkipMode = 'none' | 'for-var' | 'for-values' | 'condition' | 'sudo-flag-value'

/**
 * The distinct command names a script runs, in order of first appearance,
 * arguments ignored. Every name must be whitelisted for the whole script to
 * pass under the whitelist tier.
 * @param script - the command text a call would run.
 * @returns the deduplicated command names; empty when nothing runs.
 */
export function commandNames(script: string): readonly string[] {
  let tokens: ParseEntry[]
  try {
    tokens = parse(script)
  } catch {
    return []
  }
  const names: string[] = []
  let head = true
  let skip: SkipMode = 'none'
  let afterWrapper = false
  for (const token of tokens) {
    if (typeof token !== 'string') {
      head = true
      skip = 'none'
      afterWrapper = false
      continue
    }
    if (skip === 'for-var') { skip = 'for-values'; continue }
    if (skip === 'for-values') continue
    if (skip === 'sudo-flag-value') { skip = 'none'; continue }
    if (skip === 'condition') {
      if (CONDITION_CLOSERS.has(token)) skip = 'none'
      else continue
    }
    if (!head) continue
    if (ASSIGNMENT.test(token)) continue
    if (afterWrapper) {
      if (token.startsWith('-')) { skip = 'sudo-flag-value'; continue }
      afterWrapper = false
    }
    if (WRAPPER_WORDS.has(token)) { afterWrapper = true; continue }
    if (CONTROL_WORDS.has(token)) {
      if (FOR_WORDS.has(token)) skip = 'for-var'
      else if (CONDITION_OPENERS.has(token)) skip = 'condition'
      continue
    }
    names.push(token)
    head = false
  }
  return [...new Set(names)]
}
