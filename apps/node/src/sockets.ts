import type { Channel, HubSocket, SocketSet, WsChannel } from "@ngantor/hub";
import type { ServerWebSocket } from "bun";

export interface SocketData {
  channel: WsChannel;
}

export type BunSocket = ServerWebSocket<SocketData>;

// Bun keeps no list of a server's sockets, so the hub tracks the open ones per channel.
export class BunSocketSet implements SocketSet {
  private readonly open: Record<Channel, Map<BunSocket, HubSocket>> = {
    public: new Map(),
    detail: new Map(),
  };

  add(ws: BunSocket): { socket: HubSocket; channel: Channel } {
    const { channel } = ws.data;
    const socket: HubSocket = {
      send: (text) => {
        ws.send(text);
      },
      close: (code, reason) => ws.close(code, reason),
      exp: channel.kind === "detail" ? channel.exp : null,
    };
    this.open[channel.kind].set(ws, socket);
    return { socket, channel: channel.kind };
  }

  remove(ws: BunSocket): void {
    this.open[ws.data.channel.kind].delete(ws);
  }

  list(channel: Channel): Iterable<HubSocket> {
    // A copy, because closing a socket while iterating removes it from the map.
    return [...this.open[channel].values()];
  }

  closeAll(code: number): void {
    for (const map of Object.values(this.open)) {
      for (const ws of [...map.keys()]) {
        try {
          ws.close(code);
        } catch (err) {
          console.warn("websocket close failed", err);
        }
      }
    }
  }
}
