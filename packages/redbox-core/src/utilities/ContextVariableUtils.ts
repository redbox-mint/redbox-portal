import { ContextVariables, type ContextVariablesConfigMap } from '../forms/ContextVariables';

/** Retain the static Sails entry point while allowing explicitly configured instances. */
export class ContextVariableUtils extends ContextVariables {
  public static evaluateContextVariables(req: Sails.Req, recordData: unknown): Record<string, string> {
    const config = (sails.config.record?.contextVariables ?? {}) as ContextVariablesConfigMap;
    return new ContextVariables(config, sails.log).evaluateContextVariables(req, recordData);
  }
}
