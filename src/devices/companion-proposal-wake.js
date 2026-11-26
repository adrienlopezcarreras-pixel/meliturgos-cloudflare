export class CompanionProposalWake {
  constructor(ctx) {
    this.ctx = ctx;
  }

  webSocketMessage(socket) {
    socket.close(1008, "Notifications only");
  }

  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/connect" && request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (this.ctx.getWebSockets().length >= 4) return new Response(null, { status: 429 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (path === "/notify" && request.method === "POST") {
      for (const socket of this.ctx.getWebSockets()) {
        try { socket.send("ready"); } catch { /* HTTP polling covers disconnected clients. */ }
      }
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }
}
