declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("./index");
    durableNamespaces: "Office";
  }
  interface Env {
    NGANTOR_TOKEN_HASHES?: string;
    NGANTOR_PUBLIC_LABELS?: string;
    NGANTOR_ADMIN_USER?: string;
    NGANTOR_ADMIN_PASSWORD_HASH?: string;
    NGANTOR_SESSION_SECRET?: string;
    NGANTOR_HERMES_SECRET?: string;
    OFFICE: DurableObjectNamespace<import("./office-do").Office>;
    ASSETS: Fetcher;
  }
}
interface Env extends Cloudflare.Env {}
