import { institutionIsBehind, updateInstitution } from "../institution.js";
import { mend, type Check } from "./types.js";

export const institutionIsCurrent: Check = async (context) =>
  (await institutionIsBehind()) ? [await mend(context, "atualizei as regras da instituição", "há uma versão nova das regras da instituição", updateInstitution)] : [];
