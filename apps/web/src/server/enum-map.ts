// The only mapping between Prisma enum keys and the shared enum values (Req 3.9, 32.4).
//
// The database labels already match the Glossary through `@map` in prisma/schema.prisma, but
// Prisma Client exposes the enum keys (OWNER, IN_PROGRESS, ...). Every conversion between the
// two goes through this file.
//
// The labels are not repeated here; they come from the shared tuples. A Prisma key is the
// label upper-cased with spaces replaced by underscores. The type assertions below fail
// typecheck if a value is added, removed or renamed on only one side.
import { CATEGORIES, PRIORITIES, ROLES, STATUSES } from "@pinpoint/shared";
import type { Category, Priority, Role, Status } from "@pinpoint/shared";
import type {
  Category as DbCategory,
  Priority as DbPriority,
  Role as DbRole,
  Status as DbStatus,
} from "../generated/prisma/enums";

export type { DbCategory, DbPriority, DbRole, DbStatus };

/** Type-level version of `dbKey`: words upper-cased and joined with underscores. */
type DbKeyOf<S extends string> = S extends `${infer Head} ${infer Tail}`
  ? `${Uppercase<Head>}_${DbKeyOf<Tail>}`
  : Uppercase<S>;

type Equals<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
type _RoleKeysMatch = Assert<Equals<DbKeyOf<Role>, DbRole>>;
type _StatusKeysMatch = Assert<Equals<DbKeyOf<Status>, DbStatus>>;
type _CategoryKeysMatch = Assert<Equals<DbKeyOf<Category>, DbCategory>>;
type _PriorityKeysMatch = Assert<Equals<DbKeyOf<Priority>, DbPriority>>;

function dbKey<S extends string>(label: S): DbKeyOf<S> {
  return label.toUpperCase().replace(/ /g, "_") as DbKeyOf<S>;
}

function toDbMap<S extends string>(values: readonly S[]): Readonly<Record<S, DbKeyOf<S>>> {
  return Object.freeze(Object.fromEntries(values.map((v) => [v, dbKey(v)]))) as Record<
    S,
    DbKeyOf<S>
  >;
}

function fromDbMap<S extends string>(values: readonly S[]): Readonly<Record<DbKeyOf<S>, S>> {
  return Object.freeze(Object.fromEntries(values.map((v) => [dbKey(v), v]))) as Record<
    DbKeyOf<S>,
    S
  >;
}

export const ROLE_TO_DB: Readonly<Record<Role, DbRole>> = toDbMap(ROLES);
export const ROLE_FROM_DB: Readonly<Record<DbRole, Role>> = fromDbMap(ROLES);
export const STATUS_TO_DB: Readonly<Record<Status, DbStatus>> = toDbMap(STATUSES);
export const STATUS_FROM_DB: Readonly<Record<DbStatus, Status>> = fromDbMap(STATUSES);
export const CATEGORY_TO_DB: Readonly<Record<Category, DbCategory>> = toDbMap(CATEGORIES);
export const CATEGORY_FROM_DB: Readonly<Record<DbCategory, Category>> = fromDbMap(CATEGORIES);
export const PRIORITY_TO_DB: Readonly<Record<Priority, DbPriority>> = toDbMap(PRIORITIES);
export const PRIORITY_FROM_DB: Readonly<Record<DbPriority, Priority>> = fromDbMap(PRIORITIES);

export const toDbRole = (role: Role): DbRole => ROLE_TO_DB[role];
export const fromDbRole = (role: DbRole): Role => ROLE_FROM_DB[role];
export const toDbStatus = (status: Status): DbStatus => STATUS_TO_DB[status];
export const fromDbStatus = (status: DbStatus): Status => STATUS_FROM_DB[status];
export const toDbCategory = (category: Category): DbCategory => CATEGORY_TO_DB[category];
export const fromDbCategory = (category: DbCategory): Category => CATEGORY_FROM_DB[category];
export const toDbPriority = (priority: Priority): DbPriority => PRIORITY_TO_DB[priority];
export const fromDbPriority = (priority: DbPriority): Priority => PRIORITY_FROM_DB[priority];
