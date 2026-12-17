import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { io } from "socket.io-client";

export function useProjectRealtime(projectId: string | null) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!projectId) return;
    const socket = io("/", { transports: ["websocket", "polling"] });

    socket.on("connect", () => {
      socket.emit("subscribe:project", projectId);
    });

    const invalidateAll = () => {
      void queryClient.invalidateQueries({ queryKey: ["incidents", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["services", projectId] });
      void queryClient.invalidateQueries({ queryKey: ["incident"] });
    };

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
