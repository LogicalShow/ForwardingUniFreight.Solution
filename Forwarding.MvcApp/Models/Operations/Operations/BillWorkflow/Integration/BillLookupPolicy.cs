using System.Collections.Generic;
using BillWorkflow.Common.Abstractions;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Services;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    public class BillLookupPolicy : IBillLookupPolicy
    {
        public IReadOnlyList<BillLookupRequirement> GetRequirements(BillOfLading bill, BillContext context)
        {
            var requirements = new List<BillLookupRequirement>
            {
                CreateCustomerRequirement("Shipper", "ShipperName", bill.ShipperName),
                CreateCustomerRequirement("Consignee", "ConsigneeName", bill.ConsigneeName),
                CreatePortRequirement("PortOfLoading", "loading port", bill.PortOfLoading),
                CreatePortRequirement("PortOfDischarge", "discharge port", bill.PortOfDischarge)
            };
            var containerStep = ContainerTypeGrouping.CreateStep(bill.Containers);
            if (containerStep != null)
                foreach (var lookup in containerStep.Lookups)
                    requirements.Add(CreateContainerTypeRequirement(lookup));
            return requirements;
        }

        private static BillLookupRequirement CreateCustomerRequirement(string party, string field, string value)
        {
            return new BillLookupRequirement
            {
                StepKey = party,
                LookupKey = party,
                Role = party,
                ResolverKey = "Customer",
                DisplayName = party.ToLowerInvariant(),
                SourceParty = party,
                Source = new BillLookupSource(field),
                SearchValue = value == null ? null : value.Trim(),
                IsRequired = true
            };
        }

        private static BillLookupRequirement CreatePortRequirement(string role, string displayName, string value)
        {
            return new BillLookupRequirement
            {
                StepKey = role,
                LookupKey = role,
                Role = role,
                ResolverKey = "Port",
                DisplayName = displayName,
                Source = new BillLookupSource(role),
                SearchValue = value == null ? null : value.Trim(),
                IsRequired = true
            };
        }

        private static BillLookupRequirement CreateContainerTypeRequirement(BillReferenceLookup lookup)
        {
            return new BillLookupRequirement
            {
                StepKey = "ContainerTypes",
                LookupKey = lookup.LookupKey,
                Role = lookup.Role,
                ResolverKey = "ContainerType",
                DisplayName = "container type",
                Source = lookup.Source,
                SearchValue = lookup.SearchValue,
                IsRequired = true
            };
        }

    }
}
