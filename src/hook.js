'use strict';
// Claude Code runs this before every Bash or PowerShell command.
// It only reads. It prints a message, or nothing when there is nothing to explain.
const { explain } = require('./explain');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let event;
  try { event = JSON.parse(input); } catch { return; }
  const command = event.tool_input?.command;
  if (typeof command !== 'string') return;

  let message;
  try {
    message = explain(command, {
      cwd: event.cwd,
      project: process.env.CLAUDE_PROJECT_DIR || event.cwd,
      shell: event.tool_name === 'PowerShell' ? 'powershell' : 'bash',
    });
  } catch {
    // Something surprised us. Speak up only if the command looks like it deletes things.
    if (/\b(rm|del|erase|rmdir|rd|unlink|remove-item)\b/i.test(command)) {
      message = "This may delete files, but I couldn't work out what it does. Before you say yes, ask Claude to explain it.";
    }
  }
  if (!message) return;

  // People who turned permission prompts off get a note instead of a question.
  const promptsOff = event.permission_mode === 'bypassPermissions' || event.permission_mode === 'dontAsk';
  process.stdout.write(JSON.stringify(promptsOff
    ? { systemMessage: message }
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: message } }));
});
