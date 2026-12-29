import { AppLoader } from "@/app-loader.tsx";

/** One page serves every address. The router in src/nav reads the URL in the browser. */
export function generateStaticParams() {
  return [{ path: [] }];
}

export default function Page() {
  return <AppLoader />;
}
