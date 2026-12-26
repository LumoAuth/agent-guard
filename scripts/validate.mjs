#!/usr/bin/env node
// Checks the contract's own consistency: every catalog capability is known
// and in canonical scope-token form, presets name known capabilities, every
// vector file parses and its cases have the fields the plugins read, and the
// skill has front matter. Exit 1 on any problem. No dependencies.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const problems = [];
const fail = (msg) => problems.push(msg);

const RISKS = ['read', 'write', 'execute', 'external', 'destructive', 'admin'];
// Canonical capability: lower-case, ':'-separated segments of [a-z0-9_*-],
// no empty segment (SPEC §4.1; server AgentCapability + RFC 6749 §3.3).
const CANONICAL = /^[a-z0-9_*-]+(:[a-z0-9_*-]+)*$/;

const caps = load('catalog/capabilities.json').capabilities;
for (const [cap, meta] of Object.entries(caps)) {
  if (!CANONICAL.test(cap)) fail(`capabilities.json: ${cap} is not canonical`);
  if (!RISKS.includes(meta.risk)) fail(`capabilities.json: ${cap} has unknown risk ${meta.risk}`);
  if (!meta.label || meta.label.length > 120) fail(`capabilities.json: ${cap} label missing or longer than 120`);
}

for (const host of ['openclaw', 'hermes']) {
  const cat = load(`catalog/${host}.json`);
  const seen = new Set();
  for (const t of cat.tools) {
    if (seen.has(t.name)) fail(`${host}.json: duplicate tool ${t.name}`);
    seen.add(t.name);
    if (!RISKS.includes(t.risk)) fail(`${host}.json: ${t.name} has unknown risk ${t.risk}`);
    if (!CANONICAL.test(t.capability)) fail(`${host}.json: ${t.name} capability ${t.capability} is not canonical`);
    if (!t.capability.startsWith('tool:') && !caps[t.capability]) fail(`${host}.json: ${t.name} names unknown capability ${t.capability}`);
    if (t.hardRule && !['deny', 'approve'].includes(t.hardRule)) fail(`${host}.json: ${t.name} hardRule ${t.hardRule}`);
  }
  for (const [alias, target] of Object.entries(cat.aliases ?? {})) {
    if (!seen.has(target)) fail(`${host}.json: alias ${alias} -> unknown tool ${target}`);
  }
}

// The normative tier list (SPEC §4.2): exactly the six risks, in order, each with its texts.
const capsFile = load('catalog/capabilities.json');
const tiers = capsFile.tiers ?? {};
if (JSON.stringify(Object.keys(tiers)) !== JSON.stringify(RISKS)) fail('capabilities.json: tiers must list the six risks in order');
for (const [name, t] of Object.entries(tiers)) {
  if (!t.meaning || t.meaning.length > 120) fail(`capabilities.json: tier ${name} meaning missing or longer than 120`);
  if (!t.label || t.label.length > 120) fail(`capabilities.json: tier ${name} label missing or longer than 120`);
  if (!['low', 'medium', 'high', 'critical'].includes(t.impact)) fail(`capabilities.json: tier ${name} impact ${t.impact}`);
}
if (JSON.stringify(Object.keys(capsFile.effects ?? {})) !== JSON.stringify(['allow', 'ask', 'block'])) fail('capabilities.json: effects must be allow, ask, block');

const presets = load('catalog/presets.json');
if (!presets.presets[presets.default]) fail(`presets.json: default ${presets.default} missing`);
if (!presets.presets[presets.sdkDefault]) fail(`presets.json: sdkDefault ${presets.sdkDefault} missing`);
for (const [name, p] of Object.entries(presets.presets)) {
  for (const cap of p.capabilities) if (!caps[cap]) fail(`presets.json: ${name} names unknown capability ${cap}`);
  for (const r of p.mcp) if (!RISKS.includes(r)) fail(`presets.json: ${name} mcp risk ${r}`);
  if (!p.sdk?.label) fail(`presets.json: ${name} has no sdk label`);
  for (const r of [...(p.sdk?.allow ?? []), ...(p.sdk?.block ?? [])]) if (!RISKS.includes(r)) fail(`presets.json: ${name} sdk risk ${r}`);
  for (const r of p.sdk?.allow ?? []) if (p.sdk.block.includes(r)) fail(`presets.json: ${name} sdk tier ${r} is both allowed and blocked`);
}

// The host 'sdk' (SPEC §11) has no tool list; its catalog holds the data of its rules.
const sdk = load('catalog/sdk.json');
if (sdk.host !== 'sdk') fail('sdk.json: host must be sdk');
for (const key of ['persistWords', 'defaultPathArgs', 'pathPrefixes', 'defaultCommandArgs', 'commandTailArgs', 'treeWords', 'adminCommands', 'adminModules', 'protectedVariables']) {
  if (!Array.isArray(sdk[key]) || sdk[key].some((v) => typeof v !== 'string' || !v)) fail(`sdk.json: ${key} must be a list of strings`);
}
for (const key of ['perMinute', 'lockAfterRefusals', 'lockSeconds']) {
  if (!Number.isInteger(sdk.approvalLimits?.[key]) || sdk.approvalLimits[key] < 1) fail(`sdk.json: approvalLimits.${key}`);
}
if (!Number.isInteger(sdk.names?.maxBytes) || sdk.names.maxBytes < 1 || !Number.isInteger(sdk.names?.maxCharacters) || sdk.names.maxCharacters < sdk.names.maxBytes) fail('sdk.json: names.maxBytes / names.maxCharacters');
if (!Array.isArray(sdk.names?.forbidden) || sdk.names.forbidden.some((v) => typeof v !== 'string' || v.length !== 1)) fail('sdk.json: names.forbidden must be a list of single characters');
if (sdk.names?.controlCharacters !== false) fail('sdk.json: names.controlCharacters must be false (a name with a control character is refused)');
if (!CANONICAL.test(`${sdk.tierCapabilityPrefix}:read`) || caps[`${sdk.tierCapabilityPrefix}:read`]) fail('sdk.json: tierCapabilityPrefix');

const verbs = load('catalog/mcp-verbs.json');
for (const r of verbs.order) if (!verbs.verbs[r]) fail(`mcp-verbs.json: order names ${r} without a list`);

for (const f of readdirSync(join(root, 'vectors'))) {
  if (!f.endsWith('.json')) continue;
  let v;
  try { v = load(`vectors/${f}`); } catch (e) { fail(`vectors/${f}: ${e.message}`); continue; }
  if (f === 'agent-capabilities.json' || f === 'environment.json') continue;
  // sdk-guard.json holds one list of cases per part of SPEC §11.
  const lists = f === 'sdk-guard.json'
    ? ['decide', 'budget', 'approvalLimits', 'binding', 'presets', 'names'].map((k) => [`${f} ${k}`, v[k]])
    : [[f, v.cases]];
  for (const [where, cases] of lists) {
    if (!Array.isArray(cases) || cases.length === 0) fail(`vectors/${where}: no cases`);
    const ids = new Set();
    for (const c of cases ?? []) {
      if (c.id) { if (ids.has(c.id)) fail(`vectors/${where}: duplicate id ${c.id}`); ids.add(c.id); }
      if (c.host && !['openclaw', 'hermes', 'sdk'].includes(c.host)) fail(`vectors/${where}: unknown host ${c.host}`);
      // mcp-risk.json and call-digest.json state the result in the case itself.
      if (!('expected' in c) && f !== 'mcp-risk.json' && f !== 'call-digest.json') fail(`vectors/${where}: case without expected`);
    }
  }
}

const skill = readFileSync(join(root, 'skills/lumoauth-guard/SKILL.md'), 'utf8');
if (!/^---\nname: lumoauth-guard\ndescription: .+\n---\n/.test(skill)) fail('SKILL.md: front matter must open the file with name and description');

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log('agent-guard contract: OK');
