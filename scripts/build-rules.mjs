#!/usr/bin/env node
/**
 * Writes the deployed form of firestore.rules to dist/rules/firestore.rules: no comments, no indentation, same line
 * numbers. Firebase refuses a ruleset source above 256 KB, and half of ours is comments and indentation.
 * firebase.json points at the output. `firebase deploy` runs this as the firestore `predeploy` hook; the emulators have
 * no such hook, so run `pnpm rules:build` before `firebase emulators:*` (the `rules:*` scripts and run.sh do).
 *
 * To compare with the live rules, compare the output, not the source.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES_OUTPUT, RULES_SOURCE, stripRules } from './build-rules.logic.mjs';

const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
const src = readFileSync(at(RULES_SOURCE), 'utf8');
const out = stripRules(src);
mkdirSync(dirname(at(RULES_OUTPUT)), { recursive: true });
writeFileSync(at(RULES_OUTPUT), out);
console.log(`${RULES_SOURCE}: ${Buffer.byteLength(src)} bytes -> ${RULES_OUTPUT}: ${Buffer.byteLength(out)} bytes`);
