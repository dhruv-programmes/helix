"use client";

import dynamic from "next/dynamic";

/** Everything depends on the local copy of the workspace, so there is nothing useful to render on a server. */
export const AppLoader = dynamic(() => import("./app.tsx").then((module) => module.App), { ssr: false });
