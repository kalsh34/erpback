import { UserRole } from '../../types';
/**
 * DATA CATALOG
 *
 * Built lazily from the live Mongoose models (so every collection the app owns
 * is covered, including ones added later) and merged with a short business
 * description per collection. The descriptions are what make questions like
 * "how many active users are there" resolve to the right collection and field.
 */
export interface CatalogField {
    path: string;
    type: string;
    values?: string[];
}
export interface CatalogEntry {
    collection: string;
    description: string;
    model?: string;
    fields: CatalogField[];
}
export declare function getCatalog(): Map<string, CatalogEntry>;
/** Question-relevant, role-scoped catalog used in the system prompt. */
export declare function catalogPromptFor(role: UserRole, question: string): string;
export declare function catalogEntry(collection: string): CatalogEntry | undefined;
export declare function catalogCollections(): string[];
//# sourceMappingURL=dataCatalog.d.ts.map