import { createContext, useContext } from "react";

export interface OperatorSessionValue {
  canSignOut: boolean;
  signingOut: boolean;
  signOut: () => Promise<void>;
}

const DEFAULT_VALUE: OperatorSessionValue = {
  canSignOut: false,
  signingOut: false,
  signOut: async () => undefined,
};

export const OperatorSessionContext = createContext<OperatorSessionValue>(DEFAULT_VALUE);

export function useOperatorSession(): OperatorSessionValue {
  return useContext(OperatorSessionContext);
}
