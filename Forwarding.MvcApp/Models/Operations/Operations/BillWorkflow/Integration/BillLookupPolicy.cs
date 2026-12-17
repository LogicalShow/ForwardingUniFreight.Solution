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
                CreateCustomerRequirement(ReferenceRoles.Shipper, nameof(BillOfLading.ShipperName), bill.ShipperName),
                CreateCustomerRequirement(ReferenceRoles.Consignee, nameof(BillOfLading.ConsigneeName), bill.ConsigneeName),
                CreatePortRequirement(ReferenceRoles.PortOfLoading, bill.PortOfLoading),
                CreatePortRequirement(ReferenceRoles.PortOfDischarge, bill.PortOfDischarge)
            };
            var containerStep = ContainerTypeGrouping.CreateStep(bill.Containers);
            if (containerStep != null)
                foreach (var lookup in containerStep.Lookups)
                    requirements.Add(CreateContainerTypeRequirement(lookup));
            return requirements;
        }

        private static BillLookupRequirement CreateCustomerRequirement(string role, string fieldPath, string searchValue)
        {
            return new BillLookupRequirement
            {
                StepKey = role,
                LookupKey = role,
                Role = role,
                ResolverKey = ResolverKeys.Customer,
                DisplayName = ReferenceRoles.GetDisplayName(role),
                SourceParty = role,
                Source = new BillLookupSource(fieldPath),
                SearchValue = searchValue?.Trim(),
                IsRequired = true
            };
        }

        private static BillLookupRequirement CreatePortRequirement(string role, string searchValue)
        {
            return new BillLookupRequirement
            {
                StepKey = role,
                LookupKey = role,
                Role = role,
                ResolverKey = ResolverKeys.Port,
                DisplayName = ReferenceRoles.GetDisplayName(role),
                Source = new BillLookupSource(role),
                SearchValue = searchValue?.Trim(),
                IsRequired = true
            };
        }

        private static BillLookupRequirement CreateContainerTypeRequirement(BillReferenceLookup lookup)
        {
            return new BillLookupRequirement
            {
                StepKey = ContainerTypeLookup.StepKey,
                LookupKey = lookup.LookupKey,
                Role = lookup.Role,
                ResolverKey = ResolverKeys.ContainerType,
                DisplayName = ReferenceRoles.GetDisplayName(lookup.Role),
                Source = lookup.Source,
                SearchValue = lookup.SearchValue,
                IsRequired = true
            };
        }

    }
}
