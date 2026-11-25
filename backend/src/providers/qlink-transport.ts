// Q LINK only accepts XML calls from whitelisted IPs (54.195.3.54, 54.217.142.99), which are
// Fixie static IPs. Route Q LINK traffic through Fixie when FIXIE_URL is set; other providers
// keep connecting directly. Without FIXIE_URL, Q LINK calls go direct (and will be refused).
import { fetch as undiciFetch, ProxyAgent } from "undici";

let agent: ProxyAgent | undefined;
let agentUrl: string | undefined;

export function qlinkTransport(env: NodeJS.ProcessEnv = process.env): typeof fetch {
  const url = env.FIXIE_URL?.trim();
  if (!url) return fetch;
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error("FIXIE_URL must be an http(s) proxy URL");
  if (!agent || agentUrl !== url) { agent = new ProxyAgent(url); agentUrl = url; }
  const dispatcher = agent;
  return ((input: any, init: any = {}) => undiciFetch(input, { ...init, dispatcher })) as unknown as typeof fetch;
}
