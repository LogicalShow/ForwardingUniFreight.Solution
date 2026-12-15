using System.Collections.Generic;

namespace BillWorkflow.Common.Contracts
{
    public class ContainerTypeRecord
    {
        public int Id { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public string LocalName { get; set; }
        public string ISOCode { get; set; }
        internal string Notes { get; set; }
        internal string MatchedAlias { get; set; }
    }

    public class ContainerTypeSearchResult
    {
        public ContainerTypeSearchResult()
        {
            ContainerTypes = new List<ContainerTypeRecord>();
        }

        public List<ContainerTypeRecord> ContainerTypes { get; set; }
        public bool IsLimited { get; set; }
    }
}
