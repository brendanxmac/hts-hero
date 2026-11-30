import { ReactNode } from "react";

// An invite link's page: never in search results
export const metadata = {
  title: "Join Your Team | HTS Hero",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
