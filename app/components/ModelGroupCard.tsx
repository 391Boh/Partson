"use client";

import Image from "next/image";
import { ChevronRight } from "lucide-react";
import GroupPreviewImage from "app/components/GroupPreviewImage";
import SmartLink from "app/components/SmartLink";
import type { AutoModelGroupSummary } from "app/lib/auto-directory-data";
import { buildCatalogCarSearchPath } from "app/lib/catalog-links";
import { pluralizeUk as pluralize } from "app/lib/pluralize-uk";

const formatCount = (value: number) => value.toLocaleString("uk-UA");

// Next still renders the links into HTML. Only the group data crosses
// Flight, avoiding a second copy of the markup and encoded vehicle URLs.
export default function ModelGroupCard({
  group, categoryLabel, icon, catalogFilter, hidden,
}: {
  group: AutoModelGroupSummary;
  categoryLabel: string;
  icon: string;
  catalogFilter: { searchTerm: string; catalogVehicle: string };
  // DirectoryCollection clones direct children to filter the flat list.
  hidden?: boolean;
}) {
  // A group with real subgroups links to the whole group (all subgroups
  // included) — the individual subcategory filter is only meaningful once
  // a genuine subgroup tier exists to narrow into via the chips below.
  // Groups with no subgroups (including the "promoted" 2-tier case) keep
  // filterSubcategory on the main link — see resolveGroupFilterParams and
  // the subgroups-building comment in collectModelGroupBreakdown for why
  // that filter is load-bearing there.
  const { searchTerm, catalogVehicle } = catalogFilter;
  const hasSubgroups = group.subgroups.length > 0;
  const groupHref = buildCatalogCarSearchPath(
    searchTerm,
    group.filterGroup,
    hasSubgroups ? undefined : group.filterSubcategory,
    catalogVehicle
  );

  return (
    <article hidden={hidden} className="model-group-card">
      <div className="mgc-row">
        <span className="mgc-media">
          <Image
            src={icon}
            alt=""
            width={34}
            height={34}
            className="mgc-icon"
          />
          <GroupPreviewImage category={categoryLabel} group={group.label} thumb />
        </span>

        <div className="mgc-body">
          {/* The stretched link makes the whole card one target; subgroup
              links below sit above it. */}
          <SmartLink
            href={groupHref}
            prefetchOnViewport
            className="mgc-link"
          >
            {group.label}
          </SmartLink>
          <span className="mgc-count">
            {formatCount(group.productCount)}{" "}
            {pluralize(group.productCount, "товар", "товари", "товарів")}
          </span>
        </div>

        <span
          aria-hidden="true"
          className="mgc-go"
        >
          <ChevronRight size={18} />
        </span>
      </div>

      {hasSubgroups ? (
        <ul className="mgc-subs" aria-label={`Підгрупи «${group.label}»`}>
          {group.subgroups.map((subgroup) => (
            <li key={subgroup.slug}>
              <SmartLink
                href={buildCatalogCarSearchPath(
                  searchTerm,
                  group.filterGroup,
                  subgroup.filterSubcategory,
                  catalogVehicle
                )}
                prefetchOnViewport
                className="mgc-sub"
              >
                <span className="mgc-sub-name">{subgroup.label}</span>
                <span className="mgc-sub-count">
                  {formatCount(subgroup.productCount)}
                </span>
              </SmartLink>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
