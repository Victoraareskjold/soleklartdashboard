"use client";

import {
  createContext,
  useCallback,
  useContext,
  useState,
  ReactNode,
} from "react";

interface InstallerGroupContextType {
  installerGroupId: string | null;
  setInstallerGroupId: (id: string | null) => void;
}

const InstallerGroupContext = createContext<
  InstallerGroupContextType | undefined
>(undefined);

export const InstallerGroupProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const [installerGroupId, setInstallerGroupIdState] = useState<string | null>(
    null,
  );

  // Valget lagres alltid i localStorage. InstallerGroupSelector leser
  // localStorage hver gang installerGroupId endres, så et bytte som bare
  // satte state (f.eks. fra søket) ble overstyrt tilbake til forrige
  // installatør.
  const setInstallerGroupId = useCallback((id: string | null) => {
    setInstallerGroupIdState(id);
    if (typeof window === "undefined") return;
    if (id) localStorage.setItem("installerGroupId", id);
    else localStorage.removeItem("installerGroupId");
  }, []);

  return (
    <InstallerGroupContext.Provider
      value={{ installerGroupId, setInstallerGroupId }}
    >
      {children}
    </InstallerGroupContext.Provider>
  );
};

export const useInstallerGroup = () => {
  const context = useContext(InstallerGroupContext);
  if (!context) {
    throw new Error(
      "useInstallerGroup must be used within an InstallerGroupProvider"
    );
  }
  return context;
};
