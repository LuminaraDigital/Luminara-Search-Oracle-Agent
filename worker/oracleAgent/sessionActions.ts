/**
 * Session paths every signed-in plan may reach while the tool loop is on. Kept in a module with no
 * imports so worker/apiAccess.ts can read it without loading the agent (and through it mcpServer),
 * which made an import cycle once the memory tools started importing apiAccess's dependents.
 */
export const AGENT_SESSION_ACTIONS = ['approval', 'history', 'events'] as const;
