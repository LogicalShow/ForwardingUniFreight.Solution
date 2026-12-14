using System.Collections.Generic;

namespace BillWorkflow.Common.Contracts
{
    public class ContainerTypeLookupPage
    {
        public ContainerTypeLookupPage()
        {
            ContainerTypes = new List<ContainerTypeRecord>();
        }

        public int Page { get; set; }
        public int PageSize { get; set; }
        public bool HasMore { get; set; }
        public List<ContainerTypeRecord> ContainerTypes { get; set; }
    }
}
