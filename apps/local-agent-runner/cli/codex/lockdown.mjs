/**
 * Run once, while the image is built: records what must be switched off in this exact Codex version. The bundled model
 * catalog is rewritten so that no model brings a tool with it, and every feature that is on by default is listed to be
 * disabled. A build that cannot do either fails.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const codex = (...args) => execFileSync('/opt/cli/node_modules/.bin/codex', args, { env: { ...process.env, CODEX_HOME: '/var/tmp' }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

const catalog = JSON.parse(codex('debug', 'models', '--bundled'));
for (const model of catalog.models) {
  Object.assign(model, {
    apply_patch_tool_type: null,
    shell_type: 'disabled',
    supports_search_tool: false,
    experimental_supported_tools: [],
    tool_mode: null,
    multi_agent_version: null,
    input_modalities: ['text'],
    use_responses_lite: false,
    include_apps_usage_instructions: false,
    include_plugin_usage_instructions: false,
    include_skills_usage_instructions: false,
  });
}
const features = codex('features', 'list').split('\n').map((line) => line.trim().split(/\s+/)).filter((columns) => columns.at(-1) === 'true').map(([name]) => name);
if (!catalog.models.length || !features.includes('shell_tool') || !features.includes('unified_exec')) throw new Error('The Codex lockdown could not be written');
writeFileSync('/opt/cli/models.json', JSON.stringify(catalog));
writeFileSync('/opt/cli/features.json', JSON.stringify(features));
