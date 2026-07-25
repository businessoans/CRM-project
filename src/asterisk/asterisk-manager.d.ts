/**
 * Minimal ambient typings for the `asterisk-manager` package, which ships no
 * types of its own. We only declare the surface the relay actually uses.
 */
declare module 'asterisk-manager' {
  interface AmiAction {
    action: string;
    [key: string]: unknown;
  }

  interface AmiResponse {
    response?: string;
    message?: string;
    actionid?: string;
    uniqueid?: string;
    [key: string]: unknown;
  }

  type Callback = (err: Error | null, res: AmiResponse) => void;

  interface ManagerInstance {
    keepConnected(): void;
    action(action: AmiAction, callback?: Callback): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
    disconnect(): void;
  }

  interface ManagerConstructor {
    new (
      port: number | string,
      host: string,
      username: string,
      password: string,
      events: boolean,
    ): ManagerInstance;
  }

  const Manager: ManagerConstructor;
  export = Manager;
}
