import mongoose, { Schema, Document } from 'mongoose';

/** One row: rules that hold for every account. */
export interface IAccessPolicy extends Document {
  /** Who prepared or submitted something cannot approve it. */
  twoPersonRule: boolean;
}

const accessPolicySchema = new Schema<IAccessPolicy>({ twoPersonRule: { type: Boolean, default: true } }, { timestamps: true });

export const AccessPolicy = mongoose.model<IAccessPolicy>('AccessPolicy', accessPolicySchema);

export async function twoPersonRuleOn(): Promise<boolean> {
  return (await AccessPolicy.findOne().lean())?.twoPersonRule ?? true;
}
