import { useEffect, useMemo, useState } from "react";
import { getApiTaskAttachmentSettingsPublic } from "../lib/api";

export interface TaskAttachmentRules {
  attachmentsEnabled: boolean;
  maxFileSize: number;
  maxUploads: number;
  extensions: string;
  mimeTypes: string;
  allowedExtensions?: Set<string>;
  accept?: string;
}

const DEFAULT_RULES: TaskAttachmentRules = {
  attachmentsEnabled: true,
  maxFileSize: 2 * 1024 * 1024,
  maxUploads: 5,
  extensions: "",
  mimeTypes: "",
};

export function useTaskAttachmentSettings(
  fallbackMaxFileSize?: number,
  refreshKey?: unknown,
): TaskAttachmentRules {
  const [raw, setRaw] = useState<{
    attachmentsEnabled: boolean;
    maxFileSize: number;
    maxUploads: number;
    extensions: string;
    mimeTypes: string;
  }>({
    ...DEFAULT_RULES,
    maxFileSize: fallbackMaxFileSize || DEFAULT_RULES.maxFileSize,
  });

  useEffect(() => {
    let active = true;
    void getApiTaskAttachmentSettingsPublic()
      .then((res) => {
        if (active && res) setRaw(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [refreshKey]);

  return useMemo(() => {
    const extList = raw.extensions
      ? raw.extensions
          .split(/[\s,;]+/)
          .map((e) => e.trim().toLowerCase().replace(/^\./, ""))
          .filter(Boolean)
      : [];
    const mimeList = raw.mimeTypes
      ? raw.mimeTypes
          .split(/[\s,;]+/)
          .map((m) => m.trim().toLowerCase())
          .filter(Boolean)
      : [];
    const acceptParts = [...extList.map((e) => `.${e}`), ...mimeList];
    return {
      ...raw,
      allowedExtensions: extList.length ? new Set(extList) : undefined,
      accept: acceptParts.length ? acceptParts.join(",") : undefined,
    };
  }, [raw]);
}
