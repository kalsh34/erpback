"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.payrollTransaction = payrollTransaction;
const mongoose_1 = __importDefault(require("mongoose"));
const ApiError_1 = require("../../common/ApiError");
// Mongoose 8 propagates the transaction session to queries inside this callback.
mongoose_1.default.set('transactionAsyncLocalStorage', true);
/**
 * Payroll / assignment writes are atomic when MongoDB supports it: a replica set
 * member (or mongos) runs them inside a real session transaction.
 *
 * A standalone `mongod` has no transaction support. Rather than make the whole
 * payroll unusable there, the action runs without a session and logs a one-time
 * warning — multi-step writes can then partially apply if a step fails. Set
 * `PAYROLL_REQUIRE_TRANSACTIONS=true` to restore the hard refusal (the old 409)
 * on servers that must never write payroll non-atomically.
 */
const requireTransactions = () => process.env.PAYROLL_REQUIRE_TRANSACTIONS === 'true';
let warnedStandalone = false;
async function payrollTransaction(operation) {
    const hello = await mongoose_1.default.connection.db.admin().command({ hello: 1 });
    const transactional = !!(hello.setName || hello.msg === 'isdbgrid');
    if (transactional)
        return mongoose_1.default.connection.transaction(operation);
    if (requireTransactions()) {
        throw ApiError_1.ApiError.conflict('This action requires a MongoDB replica set for safe transactional payroll and assignment history. Configure transactions before proceeding; no records were changed.');
    }
    if (!warnedStandalone) {
        warnedStandalone = true;
        console.warn('[payroll] MongoDB is running as a standalone server (no replica set): payroll and assignment writes run WITHOUT a transaction. ' +
            'If a step fails, check the affected records before retrying. Set PAYROLL_REQUIRE_TRANSACTIONS=true to block these actions instead, ' +
            'or enable a single-node replica set for full ACID safety.');
    }
    return operation();
}
//# sourceMappingURL=payrollTransaction.js.map