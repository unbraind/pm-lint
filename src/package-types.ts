import { createEmptyExtensionRegistrationRegistry, getActiveExtensionRegistrations, PmClient, runWithActiveExtensions, setActiveExtensionRegistrations } from '@unbrained/pm-cli/sdk';

/**
 * Run in a scope of its own with the item types of all installed packages, and nothing
 * else of them.
 *
 * Without the types, pm leaves out every item of a package type and still calls a list
 * complete. Hooks stay out, because lint only observes. The running pm keeps its packages.
 */
export function withPackageTypes<T>(pmRoot: string, run: () => Promise<T>): Promise<T> {
  const item_types = getActiveExtensionRegistrations()?.item_types ?? [];
  return runWithActiveExtensions({ path: pmRoot, noExtensions: true }, async () => {
    setActiveExtensionRegistrations({ ...createEmptyExtensionRegistrationRegistry(), item_types });
    return run();
  });
}

/** Read a tracker with a client that knows the item types of all installed packages. Outside a running pm there are none. */
export async function readTracker<T>(options: { pmRoot: string; cwd?: string; author?: string }, read: (client: PmClient) => Promise<T>): Promise<T> {
  if (getActiveExtensionRegistrations() === null) return read(new PmClient({ ...options, noExtensions: true }));
  return withPackageTypes(options.pmRoot, () => read(PmClient.forActiveExtensionHost({ ...options, noExtensions: true })));
}
