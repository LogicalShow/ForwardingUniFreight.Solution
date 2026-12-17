namespace BillWorkflow.Common.Contracts
{
    internal static class ReferenceRoles
    {
        public const string Shipper = "Shipper";
        public const string Consignee = "Consignee";
        public const string PortOfLoading = "PortOfLoading";
        public const string PortOfDischarge = "PortOfDischarge";
        public const string ContainerType = "ContainerType";

        public static bool IsCustomerParty(string role)
        {
            return role == Shipper || role == Consignee;
        }

        public static string GetDisplayName(string role)
        {
            switch (role)
            {
                case PortOfLoading: return "loading port";
                case PortOfDischarge: return "discharge port";
                case ContainerType: return "container type";
                default: return role.ToLowerInvariant();
            }
        }
    }

    internal static class ResolverKeys
    {
        public const string Customer = "Customer";
        public const string Port = "Port";
        public const string ContainerType = "ContainerType";
    }

    internal static class ContainerTypeLookup
    {
        public const string StepKey = "ContainerTypes";
        public const string LookupKeyPrefix = ReferenceRoles.ContainerType + ":";
        public const string FieldPath = "Containers[].Type";
    }
}
