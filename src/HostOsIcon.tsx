import type { ReactNode } from "react";
import type { IconType } from "react-icons";
import {
  SiAlmalinux,
  SiAlpinelinux,
  SiApple,
  SiArchlinux,
  SiCentos,
  SiDebian,
  SiFedora,
  SiFreebsd,
  SiGentoo,
  SiKalilinux,
  SiLinux,
  SiLinuxmint,
  SiManjaro,
  SiNixos,
  SiOpensuse,
  SiPopos,
  SiRaspberrypi,
  SiRedhat,
  SiRockylinux,
  SiSuse,
  SiUbuntu,
} from "react-icons/si";
import { Server } from "lucide-react";

// Keys are the ID= value of /etc/os-release (or "macos"/"freebsd" from the detector).
const OS_ICONS: Record<string, { icon: IconType; color: string; label: string }> = {
  ubuntu: { icon: SiUbuntu, color: "#E95420", label: "Ubuntu" },
  debian: { icon: SiDebian, color: "#D70A53", label: "Debian" },
  centos: { icon: SiCentos, color: "#9CCD2A", label: "CentOS" },
  rhel: { icon: SiRedhat, color: "#EE0000", label: "Red Hat Enterprise Linux" },
  fedora: { icon: SiFedora, color: "#51A2DA", label: "Fedora" },
  arch: { icon: SiArchlinux, color: "#1793D1", label: "Arch Linux" },
  manjaro: { icon: SiManjaro, color: "#35BF5C", label: "Manjaro" },
  alpine: { icon: SiAlpinelinux, color: "#0D597F", label: "Alpine Linux" },
  opensuse: { icon: SiOpensuse, color: "#73BA25", label: "openSUSE" },
  "opensuse-leap": { icon: SiOpensuse, color: "#73BA25", label: "openSUSE Leap" },
  "opensuse-tumbleweed": { icon: SiOpensuse, color: "#73BA25", label: "openSUSE Tumbleweed" },
  sles: { icon: SiSuse, color: "#0C322C", label: "SUSE Linux Enterprise" },
  rocky: { icon: SiRockylinux, color: "#10B981", label: "Rocky Linux" },
  almalinux: { icon: SiAlmalinux, color: "#0F4266", label: "AlmaLinux" },
  ol: { icon: SiLinux, color: "#F80000", label: "Oracle Linux" },
  kali: { icon: SiKalilinux, color: "#557C94", label: "Kali Linux" },
  linuxmint: { icon: SiLinuxmint, color: "#86BE43", label: "Linux Mint" },
  pop: { icon: SiPopos, color: "#48B9C7", label: "Pop!_OS" },
  raspbian: { icon: SiRaspberrypi, color: "#A22846", label: "Raspberry Pi OS" },
  gentoo: { icon: SiGentoo, color: "#54487A", label: "Gentoo" },
  nixos: { icon: SiNixos, color: "#5277C3", label: "NixOS" },
  freebsd: { icon: SiFreebsd, color: "#AB2B28", label: "FreeBSD" },
  macos: { icon: SiApple, color: "#cfd6e0", label: "macOS" },
  linux: { icon: SiLinux, color: "#FCC624", label: "Linux" },
};

/** Termius-style host icon: the server's operating system, or a generic server until it is known. */
export function HostOsIcon({ os, size = 16, fallback }: { os?: string; size?: number; fallback?: ReactNode }) {
  const entry = os ? OS_ICONS[os] : undefined;
  if (!entry) return <>{fallback ?? <Server size={size} />}</>;
  const Icon = entry.icon;
  return <Icon size={size} color={entry.color} title={entry.label} aria-label={entry.label} />;
}
