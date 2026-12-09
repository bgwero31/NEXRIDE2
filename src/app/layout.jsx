import "./globals.css";
import "./nexride-design.css";
import "./ride-workspace.css";
import NexrideNativeInit from "@/components/system/NexrideNativeInit";
import NexrideSplash from "@/components/system/NexrideSplash";
import SenditSessionGate from "@/components/system/SenditSessionGate";

export const metadata = {
  title: "NEXRIDE — Where Every Ride Feels Right",
  icons: { icon: "/rides/nexride-mark.webp" },
  // SENDIT owns the manifest and standalone PWA scope.
  description: "Request. Negotiate. Ride. Track school transport.",
};

export const viewport = { themeColor: "#101827" };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <SenditSessionGate>
          <NexrideNativeInit />
          <NexrideSplash />
          {children}
        </SenditSessionGate>
      </body>
    </html>
  );
}
