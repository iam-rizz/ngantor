declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("./index");
    durableNamespaces: "Office";
  }
  interface Env {
    NGANTOR_TOKEN_HASHES: string;
    NGANTOR_PUBLIC_LABELS: string;
    OFFICE: DurableObjectNamespace<import("./office-do").Office>;
    ASSETS: Fetcher;
  }
}
interface Env extends Cloudflare.Env {}
