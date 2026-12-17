import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { io } from "socket.io-client";

export function useProjectRealtime(projectId: string | null) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!projectId) return;

    const invalidateAll = () => {
      void queryClient.invalidateQueries({ queryKey: ["incidents", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["services", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["incident"] });
    };

    const isLocalSocketHost =
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");

    if (!isLocalSocketHost) {
      // Serverless deployments do not host persistent Socket.IO sockets; use clean background polling
      const timer = setInterval(invalidateAll, 15_000);
      return () => clearInterval(timer);
    }

    const socket = io("/", { transports: ["websocket", "polling"] });

    socket.on("connect", () => {
      socket.emit("subscribe:project", projectId);
    });

    socket.on("incident:updated", invalidateAll);
    socket.on("incident:reconstructed", invalidateAll);
    socket.on("incident:investigated", invalidateAll);
    socket.on("replay:completed", invalidateAll);
    socket.on("test:executed", invalidateAll);
    socket.on("pr:verified", () => {
      void queryClient.invalidateQueries({ queryKey: ["pull-requests", projectId] });
    });

    return () => {
      socket.disconnect();
    };
  }, [projectId, queryClient]);
}
