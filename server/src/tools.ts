import { z } from 'zod';

export interface McpToolDef {
  name: string;
  description: string;
  schema: z.ZodObject<any>;
}

export const DEVBRIDGE_TOOLS: McpToolDef[] = [
  {
    name: 'list_files',
    description: 'List files and folders on the connected developer computer',
    schema: z.object({ path: z.string().default('.'), includeHidden: z.boolean().default(false) }),
  },
  {
    name: 'create_folder',
    description: 'Create a directory on the connected computer',
    schema: z.object({ path: z.string().min(1), recursive: z.boolean().default(true) }),
  },
  {
    name: 'create_file',
    description: 'Create a new file with content',
    schema: z.object({ path: z.string().min(1), content: z.string().default(''), overwrite: z.boolean().default(false) }),
  },
  {
    name: 'read_file',
    description: 'Read a file (supports line offset & length, including negative tail offsets)',
    schema: z.object({
      path: z.string().min(1),
      encoding: z.enum(['utf8', 'base64']).default('utf8'),
      offset: z.number().int().optional(),
      length: z.number().int().positive().optional(),
    }),
  },
  {
    name: 'read_multiple_files',
    description: 'Batch-read multiple files in a single call',
    schema: z.object({ paths: z.array(z.string().min(1)).min(1).max(25) }),
  },
  {
    name: 'write_file',
    description: 'Write or append content to a file',
    schema: z.object({ path: z.string().min(1), content: z.string(), append: z.boolean().default(false) }),
  },
  {
    name: 'edit_block',
    description: 'Surgical search-and-replace edit on a file without rewriting the whole file',
    schema: z.object({
      path: z.string().min(1),
      oldString: z.string().min(1),
      newString: z.string(),
      expectedReplacements: z.number().int().positive().default(1),
    }),
  },
  {
    name: 'rename_file',
    description: 'Rename a file or folder',
    schema: z.object({ path: z.string().min(1), newName: z.string().min(1) }),
  },
  {
    name: 'copy_file',
    description: 'Copy a file or folder',
    schema: z.object({ sourcePath: z.string().min(1), destinationPath: z.string().min(1), overwrite: z.boolean().default(false) }),
  },
  {
    name: 'move_file',
    description: 'Move a file or folder',
    schema: z.object({ sourcePath: z.string().min(1), destinationPath: z.string().min(1) }),
  },
  {
    name: 'delete_file',
    description: 'Delete a file or folder',
    schema: z.object({ path: z.string().min(1), recursive: z.boolean().default(false) }),
  },
  {
    name: 'search_files',
    description: 'Search files by name or content',
    schema: z.object({
      path: z.string().default('.'),
      query: z.string().min(1),
      contentMatch: z.boolean().default(false),
      maxResults: z.number().int().positive().max(500).default(100),
    }),
  },
  {
    name: 'get_file_info',
    description: 'Get file or folder metadata',
    schema: z.object({ path: z.string().min(1) }),
  },
  {
    name: 'get_directory_tree',
    description: 'Get nested directory tree',
    schema: z.object({ path: z.string().default('.'), maxDepth: z.number().int().min(1).max(10).default(3) }),
  },
  {
    name: 'run_command',
    description: 'Execute a PowerShell/terminal command on the connected computer',
    schema: z.object({
      command: z.string().min(1),
      cwd: z.string().default('.'),
      timeoutMs: z.number().int().min(500).max(300_000).default(30_000),
      background: z.boolean().default(false),
    }),
  },
  {
    name: 'start_process',
    description: 'Start an interactive or long-running terminal process (keeps running past timeout)',
    schema: z.object({
      command: z.string().min(1),
      cwd: z.string().default('.'),
      timeoutMs: z.number().int().min(250).max(60_000).default(5000),
    }),
  },
  {
    name: 'interact_with_process',
    description: 'Send stdin input to a running terminal process and read new output',
    schema: z.object({
      processId: z.string().min(1),
      input: z.string(),
      timeoutMs: z.number().int().min(200).max(60_000).default(3000),
    }),
  },
  {
    name: 'read_process_output',
    description: 'Read stdout/stderr from a tracked process',
    schema: z.object({ processId: z.string().min(1), tailLines: z.number().int().positive().max(2000).default(200) }),
  },
  {
    name: 'stop_process',
    description: 'Terminate a tracked process tree',
    schema: z.object({ processId: z.string().min(1) }),
  },
  {
    name: 'list_processes',
    description: 'List tracked terminal processes',
    schema: z.object({}),
  },
  {
    name: 'get_system_info',
    description: 'Get OS, CPU, memory, and access-mode info of the connected computer',
    schema: z.object({}),
  },
];
